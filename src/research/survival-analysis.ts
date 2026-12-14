/** Aggregation of survival outcomes: arms, Wilson intervals, matched odds, file clusters. */

import type { DesignFix } from "./design-fix.ts";
import { type Matching, type Unit, unitId } from "./survival.ts";
import {
	type ConditionalOdds,
	conditionalOdds,
	type Interval,
	minimumDetectableRate,
	wilson,
} from "./survival-stats.ts";

export interface UnitOutcome {
	/** Gone or substantially changed by the latest checkout. */
	goneOrChanged: boolean;
	outcome: string;
	/** Matching simplifying commits; null when history was unavailable for this unit. */
	actRef: ActHit[] | null;
	/** The design-fix category (src/research/design-fix.ts); null without a latest triage scan. */
	design?: DesignFix | null;
}

export interface ActHit {
	sha: string;
	subject: string;
}

export interface ArmStat {
	n: number;
	k: number;
	rate: number | null;
	interval: Interval;
}

export interface ActArm {
	n: number;
	hits: number;
	rate: number | null;
	interval: Interval;
}

export interface SliceResult {
	label: string;
	cases: ArmStat;
	controls: ArmStat;
	odds: ConditionalOdds;
	actRef: { available: boolean; cases: ActArm; controls: ActArm };
	/** Smallest case rate distinguishable from the control rate at 80% power. */
	minimumDetectableRate: number | null;
}

export type Outcomes = ReadonlyMap<string, UnitOutcome>;

const arm = (k: number, n: number): ArmStat => ({
	n,
	k,
	rate: n === 0 ? null : k / n,
	interval: wilson(k, n),
});

const actArm = (units: readonly Unit[], outcomes: Outcomes): ActArm => {
	const known = units.flatMap((u) => {
		const hits = outcomes.get(unitId(u))?.actRef;
		return hits === null || hits === undefined ? [] : [hits.length > 0];
	});
	const hits = known.filter(Boolean).length;
	return {
		n: known.length,
		hits,
		rate: known.length === 0 ? null : hits / known.length,
		interval: wilson(hits, known.length),
	};
};

const gone = (unit: Unit, outcomes: Outcomes): boolean =>
	outcomes.get(unitId(unit))?.goneOrChanged ?? false;

/** One analysis slice over matched cases whose outcomes are all known. */
export function analyseSlice(
	label: string,
	matched: Matching["matched"],
	outcomes: Outcomes,
): SliceResult {
	const known = matched.filter(
		(m) => outcomes.has(unitId(m.unit)) && m.controls.every((c) => outcomes.has(unitId(c))),
	);
	const cases = known.map((m) => m.unit);
	const controls = known.flatMap((m) => m.controls);
	let caseOnly = 0;
	let controlOnly = 0;
	for (const m of known)
		for (const c of m.controls) {
			const a = gone(m.unit, outcomes);
			const b = gone(c, outcomes);
			if (a && !b) caseOnly++;
			if (b && !a) controlOnly++;
		}
	const controlArm = arm(controls.filter((u) => gone(u, outcomes)).length, controls.length);
	const actCases = actArm(cases, outcomes);
	const actControls = actArm(controls, outcomes);
	return {
		label,
		cases: arm(cases.filter((u) => gone(u, outcomes)).length, cases.length),
		controls: controlArm,
		odds: conditionalOdds(caseOnly, controlOnly),
		actRef: { available: actCases.n > 0, cases: actCases, controls: actControls },
		minimumDetectableRate: minimumDetectableRate(cases.length, controlArm.rate ?? 0),
	};
}

/** One case per file (the first by id) so units sharing a file are not counted as independent. */
export function onePerFile(matched: Matching["matched"]): Matching["matched"] {
	const seen = new Set<string>();
	return matched.filter((m) => {
		const key = `${m.unit.repository}\0${m.unit.path}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}
