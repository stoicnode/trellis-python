/**
 * Commit-history survival test (research only; outside `trellis audit`): do units that triage
 * flagged (or routed to a model) at the pin get reworked, renamed, merged or removed by a later
 * checkout more often than matched unflagged units of the same repository? Association only: it
 * cannot show the flagged code is bad, and it never replaces labels.
 */

import { createHash } from "node:crypto";
import type { TriageScan } from "./aposd-triage.ts";
import { classSloc, moduleSloc, type Tree } from "./survival-text.ts";

export type UnitKind = "shallow-module" | "exception-density";
export type Band = "flag" | "needs-model" | "exempt";

export interface Unit {
	repository: string;
	kind: UnitKind;
	path: string;
	/** Class name, or "module". */
	owner: string;
	band: Band;
	sloc: number;
	/** A module with at least one function-level handler (the control eligibility rule). */
	handlerModule: boolean;
}

export const unitId = (unit: Unit): string =>
	`${unit.repository}:${unit.kind}:${unit.path}:${unit.owner}`;

/** Every triaged unit of one repository with its band and size at the pin. */
export function unitsOf(repository: string, scan: TriageScan, pin: Tree): Unit[] {
	const shallow = scan.shallow.map(
		(r): Unit => ({
			repository,
			kind: "shallow-module",
			path: r.path,
			owner: r.className,
			band: r.triage.band,
			sloc: classSloc(pin.get(r.path) ?? "", r.className),
			handlerModule: false,
		}),
	);
	const density = scan.density.map(
		(r): Unit => ({
			repository,
			kind: "exception-density",
			path: r.path,
			owner: "module",
			band: r.triage.band,
			sloc: moduleSloc(pin.get(r.path) ?? ""),
			handlerModule: r.facts.handlerFunctions >= 1,
		}),
	);
	return [...shallow, ...density];
}

const depth = (path: string): number => path.split("/").length;
const isCase = (unit: Unit): boolean => unit.band !== "exempt";

function controlEligible(unit: Unit): boolean {
	if (unit.band !== "exempt") return false;
	return unit.kind === "shallow-module" || unit.handlerModule;
}

const hash = (seed: string, a: string, b = ""): string =>
	createHash("sha256").update(`${seed}\0${a}\0${b}`).digest("hex");

export interface MatchedCase {
	unit: Unit;
	controls: Unit[];
}

export interface Matching {
	matched: MatchedCase[];
	/** Cases with no control at all; reported, never dropped silently. */
	unmatched: Unit[];
}

export const CONTROLS_PER_CASE = 3;
/** Size tolerance of matching; the design-fix margin reuses it (src/research/design-fix.ts). */
export const SLOC_TOLERANCE = 0.25;

/**
 * Up to three same-repository, same-kind, unflagged controls per case within +-25% sloc and the
 * same path depth, nearest by size then seeded hash, drawn without replacement.
 */
export function matchControls(units: readonly Unit[], seed: string): Matching {
	const cases = units
		.filter(isCase)
		.sort((a, b) => (hash(seed, unitId(a)) < hash(seed, unitId(b)) ? -1 : 1));
	const taken = new Set<string>();
	const matched: MatchedCase[] = [];
	const unmatched: Unit[] = [];
	for (const unit of cases) {
		const near = units
			.filter(
				(c) =>
					controlEligible(c) &&
					c.repository === unit.repository &&
					c.kind === unit.kind &&
					depth(c.path) === depth(unit.path) &&
					Math.abs(c.sloc - unit.sloc) <= SLOC_TOLERANCE * unit.sloc &&
					!taken.has(unitId(c)),
			)
			.sort(
				(a, b) =>
					Math.abs(a.sloc - unit.sloc) - Math.abs(b.sloc - unit.sloc) ||
					(hash(seed, unitId(unit), unitId(a)) < hash(seed, unitId(unit), unitId(b)) ? -1 : 1),
			)
			.slice(0, CONTROLS_PER_CASE);
		for (const c of near) taken.add(unitId(c));
		if (near.length === 0) unmatched.push(unit);
		else matched.push({ unit, controls: near });
	}
	return { matched, unmatched };
}
