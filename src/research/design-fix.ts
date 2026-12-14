/**
 * Design-fix categoriser for the survival test (research only; no model, no scoring input): did a
 * unit's own APOSD rule metric move to the healthy side between the pin and the latest checkout,
 * by a design change, rather than merely churn? The outcome is defined by metric movement only, so
 * it applies identically to flagged cases and exempt controls; the band is evidence, never a
 * precondition. Cases the rules cannot settle become `ambiguous` and carry a model packet (the
 * packet is only data here: nothing in this module calls a model).
 */

import type { Triage } from "../metrics/aposd-types.ts";
import type { TriageScan } from "./aposd-triage.ts";
import { type Band, SLOC_TOLERANCE, type Unit, type UnitKind } from "./survival.ts";
import {
	absorbingFile,
	classifyUnit,
	classSpan,
	moduleSloc,
	type Outcome,
	type Tree,
} from "./survival-text.ts";

/**
 * The one margin: a metric must move by a factor of at least 1 + 0.25 (higher-is-better) or
 * 1 / (1 + 0.25) (lower-is-better) to count as better or worse. It is the survival test's own
 * size tolerance (`SLOC_TOLERANCE`), the existing definition of "materially the same size" that
 * matches controls to cases, so no new constant is introduced: a unit changes materially in the
 * same sense it is matched materially alike. Fixed here before the rule was run on the data.
 */
export const DESIGN_MARGIN = SLOC_TOLERANCE;

/** A movement of at least this share of the margin, but short of it, is too close to call. */
export const NEAR_MARGIN_SHARE = 0.5;

export const CATEGORIES = [
	"fixed",
	"worsened",
	"unrelated-change",
	"removed",
	"unchanged",
	"ambiguous",
] as const;
export type Category = (typeof CATEGORIES)[number];

export type Movement = "better" | "near-better" | "worse" | "flat";
type Direction = "higher" | "lower";

/** How far `after` moved toward the healthy side, as a factor above 1 for better. */
function gain(before: number, after: number, direction: Direction): number {
	const [good, bad] = direction === "higher" ? [after, before] : [before, after];
	if (bad === 0) return good > 0 ? Number.POSITIVE_INFINITY : 1;
	return good / bad;
}

/** Movement of one metric against the margin. */
export function movement(before: number, after: number, direction: Direction): Movement {
	const g = gain(before, after, direction);
	if (g >= 1 + DESIGN_MARGIN) return "better";
	if (g >= 1 + DESIGN_MARGIN * NEAR_MARGIN_SHARE) return "near-better";
	if (g <= 1 / (1 + DESIGN_MARGIN)) return "worse";
	return "flat";
}

export interface DesignEvidence {
	/** Rule name and the problem it stands for. */
	rule: string;
	metric: string;
	before: number | null;
	after: number | null;
	bandBefore: Band | null;
	bandAfter: Band | null;
	/** The gone-or-changed outcome class of the unit between the two trees. */
	outcome: Outcome;
	movement: Movement | null;
	/** The latest path of a surviving unit, or the file that absorbed a removed one. */
	latestPath: string | null;
	note: string;
}

export interface DesignFix {
	category: Category;
	evidence: DesignEvidence;
	/** Present exactly when the category is `ambiguous`. */
	packet: AmbiguityPacket | null;
}

export interface DesignInput {
	unit: Pick<Unit, "repository" | "kind" | "path" | "owner">;
	pin: Tree;
	latest: Tree;
	pinScan: TriageScan;
	latestScan: TriageScan;
	/** Pin path to latest path (from `git diff -M`). */
	renames: ReadonlyMap<string, string>;
}

interface Measured {
	value: number;
	/** Count the metric is a rate of; a better or worse reading needs it to move the same way. */
	count: number | null;
	band: Band;
	path: string;
}

interface KindRule {
	name: string;
	/** The design problem the question names. */
	problem: string;
	metric: string;
	direction: Direction;
	/** Whether a unit absorbed into another file is a fix of this problem (Inline Class). */
	absorbedIsFix: boolean;
	measure(input: DesignInput, scan: "pin" | "latest", home: string | null): Measured | null;
}

const bandOf = (triage: Triage): Band => triage.band;

const SHALLOW: KindRule = {
	name: "shallow-module",
	problem: "a shallow class (an interface about as large as the work it hides)",
	metric: "depthRatio (closure sloc per public method and caller parameter)",
	direction: "higher",
	absorbedIsFix: true,
	measure({ unit, pinScan, latestScan }, scan, home) {
		const records = (scan === "pin" ? pinScan : latestScan).shallow;
		const same = records.filter((r) => r.className === unit.owner);
		const here = same.find((r) => r.path === (home ?? unit.path));
		const found = here ?? (scan === "latest" && same.length === 1 ? same[0] : undefined);
		if (found === undefined) return null;
		return {
			value: found.facts.depthRatio,
			count: null,
			band: bandOf(found.triage),
			path: found.path,
		};
	},
};

const DENSITY: KindRule = {
	name: "exception-density",
	problem: "exception-handling density (special cases the interface could define away)",
	metric: "handler density (try/except handlers per module sloc)",
	direction: "lower",
	absorbedIsFix: false,
	measure({ unit, pin, latest, pinScan, latestScan }, scan, home) {
		const path = scan === "pin" ? unit.path : (home ?? unit.path);
		const record = (scan === "pin" ? pinScan : latestScan).density.find((r) => r.path === path);
		const sloc = moduleSloc((scan === "pin" ? pin : latest).get(path) ?? "");
		if (record === undefined || sloc === 0) return null;
		return {
			value: record.facts.handlers / sloc,
			count: record.facts.handlers,
			band: bandOf(record.triage),
			path,
		};
	},
};

/**
 * One rule per survival unit kind. The record is exhaustive over `UnitKind`, so adding a kind (for
 * example pass-through-method, pass-through-variable, pass-through-class or repeated-handler) to the
 * survival units fails the typecheck until its rule is written here. The survival units come from
 * the shallow-module and exception-density triage records only, so those are the two rules.
 */
export const KIND_RULES: Record<UnitKind, KindRule> = {
	"shallow-module": SHALLOW,
	"exception-density": DENSITY,
};

function evidenceOf(rule: KindRule, outcome: Outcome, note: string): DesignEvidence {
	return {
		rule: rule.name,
		metric: rule.metric,
		before: null,
		after: null,
		bandBefore: null,
		bandAfter: null,
		outcome,
		movement: null,
		latestPath: null,
		note,
	};
}

/** The latest home of a surviving unit: its renamed path, else the only other file defining it. */
function homeOf(input: DesignInput): string | null {
	const { unit, latest, renames } = input;
	const home = renames.get(unit.path) ?? unit.path;
	if (unit.owner === "module") return latest.has(home) ? home : null;
	if (classSpan(latest.get(home) ?? "", unit.owner) !== null) return home;
	const elsewhere = [...latest].filter(([, text]) => classSpan(text, unit.owner) !== null);
	return elsewhere.length === 1 ? (elsewhere[0]?.[0] ?? null) : null;
}

/** The unit's lines are the same at its latest home (the outcome rule is looser than this). */
function sameText(input: DesignInput): boolean {
	const home = homeOf(input);
	if (home === null) return false;
	const text = input.latest.get(home) ?? "";
	const now =
		input.unit.owner === "module" ? text.split("\n") : (classSpan(text, input.unit.owner) ?? []);
	return unitLines(input).join("\n") === now.join("\n");
}

function unitLines(input: DesignInput): string[] {
	const text = input.pin.get(input.unit.path) ?? "";
	return input.unit.owner === "module"
		? text.split("\n")
		: (classSpan(text, input.unit.owner) ?? []);
}

/** Lines of each snippet a packet carries; a longer unit is cut and says so. */
export const SNIPPET_LINES = 60;

export interface Snippet {
	path: string;
	text: string;
	/** Whether the unit was cut at `SNIPPET_LINES`. */
	truncated: boolean;
}

/** One yes/no question for a model, with the deterministic evidence that could not settle it. */
export interface AmbiguityPacket {
	repository: string;
	kind: UnitKind;
	path: string;
	owner: string;
	question: string;
	evidence: DesignEvidence;
	before: Snippet;
	/** Null when the unit has no latest text (it was absorbed or its record vanished). */
	after: Snippet | null;
}

function snippet(path: string, text: string, owner: string): Snippet {
	const lines = owner === "module" ? text.split("\n") : (classSpan(text, owner) ?? []);
	return {
		path,
		text: lines.slice(0, SNIPPET_LINES).join("\n"),
		truncated: lines.length > SNIPPET_LINES,
	};
}

function ambiguityPacket(input: DesignInput, problem: string, evidence: DesignEvidence) {
	const { unit, pin, latest } = input;
	const at = evidence.latestPath ?? homeOf(input);
	const after = at === null ? undefined : latest.get(at);
	return {
		repository: unit.repository,
		kind: unit.kind,
		path: unit.path,
		owner: unit.owner,
		question: `Did this change fix ${problem}? Answer yes or no.`,
		evidence,
		before: snippet(unit.path, pin.get(unit.path) ?? "", unit.owner),
		after: at === null || after === undefined ? null : snippet(at, after, unit.owner),
	} satisfies AmbiguityPacket;
}

/** The packets of every ambiguous result as JSON Lines (empty string when there are none). */
export function packetsJsonl(results: readonly DesignFix[]): string {
	return results
		.flatMap((r) => (r.packet === null ? [] : [`${JSON.stringify(r.packet)}\n`]))
		.join("");
}

type Verdict = [Category, string];

/** The category and reason of a measured movement; the band only ever turns a fix into a question. */
export function verdict(move: Movement, bandAfter: Band): Verdict {
	if (move === "worse") return ["worsened", "metric moved past the margin away from healthy"];
	if (move === "near-better") return ["ambiguous", "improvement inside the margin boundary zone"];
	if (move === "better" && bandAfter === "flag")
		return ["ambiguous", "metric improved past the margin but triage still flags the unit"];
	if (move === "better") return ["fixed", "metric improved past the margin"];
	return ["unrelated-change", "metric did not cross the margin"];
}

/** A rate only counts as moved when its count moved the same way (growth dilutes, shrinkage concentrates). */
function guarded(move: Movement, before: Measured, after: Measured): Movement {
	if (before.count === null || after.count === null) return move;
	const improved = move === "better" || move === "near-better";
	if (improved && after.count >= before.count) return "flat";
	if (move === "worse" && after.count <= before.count) return "flat";
	return move;
}

function result(input: DesignInput, rule: KindRule, category: Category, e: DesignEvidence) {
	const packet = category === "ambiguous" ? ambiguityPacket(input, rule.problem, e) : null;
	return { category, evidence: e, packet };
}

/** Outcomes that need no metric: untouched, deleted, or absorbed into another file. */
function shortcut(input: DesignInput, rule: KindRule, outcome: Outcome): DesignFix | null {
	const { unit, latest, renames } = input;
	const plain = (note: string) => evidenceOf(rule, outcome, note);
	if (outcome === "unchanged" && sameText(input))
		return result(
			input,
			rule,
			"unchanged",
			plain("text identical at the pin and the latest checkout"),
		);
	if (outcome === "removed")
		return result(
			input,
			rule,
			"removed",
			plain("gone with no absorption evidence (feature removal)"),
		);
	if (outcome !== "merged") return null;
	const into = absorbingFile(unitLines(input), latest, renames.get(unit.path) ?? unit.path);
	const where = into ?? "another file";
	const note = rule.absorbedIsFix
		? `absorbed into ${where}: Inline Class evidence`
		: `absorbed into ${where}: the handler metric cannot be attributed across files`;
	return result(input, rule, rule.absorbedIsFix ? "fixed" : "ambiguous", {
		...plain(note),
		latestPath: into,
	});
}

function settle(input: DesignInput, rule: KindRule): DesignFix {
	const { unit, pin, latest, renames } = input;
	const outcome = classifyUnit(unit, pin, latest, renames);
	const quick = shortcut(input, rule, outcome);
	if (quick !== null) return quick;
	const before = rule.measure(input, "pin", null);
	const after = rule.measure(input, "latest", homeOf(input));
	if (before === null || after === null) {
		const why =
			before === null
				? "the unit has no triage record at the pin"
				: "the unit survives but triage no longer records it (metric unmeasurable)";
		return result(input, rule, "ambiguous", evidenceOf(rule, outcome, why));
	}
	const move = guarded(movement(before.value, after.value, rule.direction), before, after);
	const [verdictCategory, note] = verdict(move, after.band);
	const category =
		verdictCategory === "unrelated-change" && outcome === "unchanged"
			? "unchanged"
			: verdictCategory;
	return result(input, rule, category, {
		...evidenceOf(rule, outcome, note),
		before: before.value,
		after: after.value,
		bandBefore: before.band,
		bandAfter: after.band,
		movement: move,
		latestPath: after.path,
	});
}

/** Categorise one unit between the pin and the latest checkout. */
export function categoriseDesignFix(input: DesignInput): DesignFix {
	return settle(input, KIND_RULES[input.unit.kind]);
}
