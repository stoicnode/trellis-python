/**
 * Declarative decision rules for `aposd.*` findings (SPEC §6.5 `review.rules`).
 * A rule is data: a finding kind, `when` predicates over the finding's facts,
 * `unless` exceptions that each name the fact they rest on, and one outcome
 * from a closed set. No executable configuration, no model.
 */
import { createHash } from "node:crypto";

import {
	OUTCOMES,
	type Outcome,
	type Predicate,
	type ReviewRule as Rule,
} from "../contract/review-config.ts";

export { reviewConfigSchema, ruleSchema } from "../contract/review-config.ts";
export { OUTCOMES, type Outcome, type Predicate, type Rule };

type Facts = Record<string, unknown>;

function lookup(facts: Facts, path: string): unknown {
	let current: unknown = facts;
	for (const part of path.split(".")) {
		if (part === "length" && Array.isArray(current)) current = current.length;
		else if (typeof current === "object" && current !== null && part in current)
			current = (current as Facts)[part];
		else return undefined;
	}
	return current;
}

function ordered(op: Predicate["op"], actual: unknown, expected: unknown): boolean {
	if (typeof actual !== "number" || typeof expected !== "number") return false;
	if (op === "gte") return actual >= expected;
	if (op === "lte") return actual <= expected;
	return op === "gt" ? actual > expected : actual < expected;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A predicate on an absent fact is false: an exception without evidence never applies. */
export function holds(predicate: Predicate, facts: Facts): boolean {
	const actual = lookup(facts, predicate.fact);
	if (actual === undefined) return false;
	const expected = predicate.value;
	switch (predicate.op) {
		case "eq":
			return same(actual, expected);
		case "neq":
			return !same(actual, expected);
		case "in":
			return Array.isArray(expected) && expected.some((v) => same(v, actual));
		case "truthy":
			return Boolean(actual);
		case "falsy":
			return !actual;
		case "nonempty":
			return Array.isArray(actual) ? actual.length > 0 : actual !== "" && actual !== null;
		default:
			return ordered(predicate.op, actual, expected);
	}
}

/** Fill `{fact}` placeholders; null when any placeholder has no value (the cost is unproven). */
export function fillCost(template: string, facts: Facts): string | null {
	let missing = false;
	const filled = template.replace(/\{([^}]+)\}/g, (_match, path: string) => {
		const value = lookup(facts, path.trim());
		if (value === undefined || value === null) {
			missing = true;
			return "";
		}
		return Array.isArray(value) ? value.join(", ") : String(value);
	});
	return missing ? null : filled;
}

export interface TrailEntry {
	rule: string;
	result: "not-this-kind" | "when-failed" | "exception-applied" | "matched";
	/** The exception's evidence fact, or the downgrade reason. */
	note?: string;
}

export interface Decision {
	outcome: Outcome;
	rule: string | null;
	cost: string | null;
	trail: TrailEntry[];
}

/** First matching rule wins; every evaluation is recorded so a finding carries its decision trail. */
export function decide(kind: string, facts: Facts, rules: readonly Rule[]): Decision {
	const trail: TrailEntry[] = [];
	for (const rule of rules) {
		if (rule.kind !== kind) {
			trail.push({ rule: rule.id, result: "not-this-kind" });
			continue;
		}
		if (!rule.when.every((p) => holds(p, facts))) {
			trail.push({ rule: rule.id, result: "when-failed" });
			continue;
		}
		const exception = rule.unless.find((p) => holds(p, facts));
		if (exception !== undefined) {
			trail.push({ rule: rule.id, result: "exception-applied", note: exception.fact });
			continue;
		}
		const cost = rule.cost === undefined ? null : fillCost(rule.cost, facts);
		if (rule.outcome === "blocking" && cost === null) {
			trail.push({
				rule: rule.id,
				result: "matched",
				note: "cost unproven: downgraded to non-blocking",
			});
			return { outcome: "non-blocking", rule: rule.id, cost: null, trail };
		}
		trail.push({ rule: rule.id, result: "matched" });
		return { outcome: rule.outcome, rule: rule.id, cost, trail };
	}
	return { outcome: "non-blocking", rule: null, cost: null, trail };
}

/** Stable identity of a rule table, so a rule change is never mistaken for a code change. */
export function ruleDigest(rules: readonly Rule[]): string {
	return createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 16);
}
