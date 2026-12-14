/**
 * Report section for the design-fixed outcome (research only): the matched odds of a design fix
 * beside gone-or-changed, category counts per arm, and the ambiguous count. The outcome is the
 * same rule for flagged cases and controls (src/research/design-fix.ts).
 */

import { CATEGORIES, type Category, packetsJsonl } from "./design-fix.ts";
import { type Matching, type Unit, unitId } from "./survival.ts";
import { analyseSlice, type SliceResult, type UnitOutcome } from "./survival-analysis.ts";
import type { Pooled } from "./survival-pooled.ts";
import { oddsCell, pct } from "./survival-report.ts";
import type { RepoRun } from "./survival-run.ts";

type Matched = Matching["matched"][number];

const categoryOf = (u: Unit, outcomes: ReadonlyMap<string, UnitOutcome>): Category | null =>
	outcomes.get(unitId(u))?.design?.category ?? null;

/** Outcomes where `goneOrChanged` carries the design-fixed flag; units without a design result are absent. */
function fixedOutcomes(
	runs: readonly RepoRun[],
	ambiguousIsFixed: boolean,
): Map<string, UnitOutcome> {
	const out = new Map<string, UnitOutcome>();
	for (const run of runs)
		for (const [id, o] of run.outcomes) {
			const category = o.design?.category;
			if (category === undefined) continue;
			const fixed = category === "fixed" || (ambiguousIsFixed && category === "ambiguous");
			out.set(id, { ...o, goneOrChanged: fixed, actRef: null });
		}
	return out;
}

/** The pairs with every ambiguous unit dropped (a case that is ambiguous leaves, so does a control). */
function withoutAmbiguous(
	matched: readonly Matched[],
	outcomes: ReadonlyMap<string, UnitOutcome>,
): Matched[] {
	const clear = (u: Unit) => categoryOf(u, outcomes) !== "ambiguous";
	return matched
		.filter((m) => clear(m.unit))
		.map((m) => ({ unit: m.unit, controls: m.controls.filter(clear) }))
		.filter((m) => m.controls.length > 0);
}

function table(slices: readonly SliceResult[]): string {
	const arm = (a: SliceResult["cases"]) => `${a.k}/${a.n} = ${pct(a.rate)}`;
	return [
		"| slice | flagged design-fixed | control design-fixed | conditional odds ratio (exact 95%) | min detectable flagged rate |",
		"| --- | --- | --- | --- | --- |",
		...slices.map(
			(s) =>
				`| ${s.label} | ${arm(s.cases)} | ${arm(s.controls)} | ${oddsCell(s)} | ${pct(s.minimumDetectableRate)} |`,
		),
	].join("\n");
}

function counts(
	rows: ReadonlyArray<{ label: string; cases: readonly Unit[]; controls: readonly Unit[] }>,
	outcomes: ReadonlyMap<string, UnitOutcome>,
): string {
	const line = (label: string, arm: string, units: readonly Unit[]) =>
		`| ${label} | ${arm} | ${units.length} | ${CATEGORIES.map((c) => units.filter((u) => categoryOf(u, outcomes) === c).length).join(" | ")} |`;
	return [
		`| set | arm | units | ${CATEGORIES.join(" | ")} |`,
		`| --- | --- | --- | ${CATEGORIES.map(() => "---").join(" | ")} |`,
		...rows.flatMap((r) => [
			line(r.label, "flagged", r.cases),
			line(r.label, "control", r.controls),
		]),
	].join("\n");
}

/** The JSON Lines of every ambiguous matched unit, one model packet per line. */
export function designPackets(runs: readonly RepoRun[]): string {
	const matched = new Set(
		runs.flatMap((r) => r.matching.matched.flatMap((m) => [m.unit, ...m.controls].map(unitId))),
	);
	return packetsJsonl(
		runs.flatMap((r) =>
			[...r.outcomes]
				.filter(([id]) => matched.has(id))
				.flatMap(([, o]) => (o.design === null || o.design === undefined ? [] : [o.design])),
		),
	);
}

export function renderDesignFixed(runs: readonly RepoRun[], p: Pooled): string {
	const live = runs.filter((r) => r.excluded === null);
	const primary = fixedOutcomes(live, false);
	const upper = fixedOutcomes(live, true);
	const all = live.flatMap((r) => r.matching.matched);
	const independent = p.independent;
	const units = (m: readonly Matched[]) => ({
		cases: m.map((x) => x.unit),
		controls: m.flatMap((x) => x.controls),
	});
	const known = (m: readonly Matched[]) => m.filter((x) => primary.has(unitId(x.unit)));
	const kind = (k: Unit["kind"]) => independent.filter((m) => m.unit.kind === k);
	const slices = [
		analyseSlice(
			"independent: one case per file, one control each (PRIMARY)",
			known(independent),
			primary,
		),
		analyseSlice(
			"independent, ambiguous pairs dropped",
			withoutAmbiguous(known(independent), primary),
			primary,
		),
		analyseSlice("independent, ambiguous counted as fixed", known(independent), upper),
		analyseSlice("pooled over nested windows (not independent)", known(all), primary),
		analyseSlice(
			"independent, shallow-module only (exploratory)",
			known(kind("shallow-module")),
			primary,
		),
		analyseSlice(
			"independent, exception-density only (exploratory)",
			known(kind("exception-density")),
			primary,
		),
	];
	const ambiguous = (m: readonly Matched[]) => {
		const u = units(m);
		return [...u.cases, ...u.controls].filter((x) => categoryOf(x, primary) === "ambiguous").length;
	};
	const total = units(all).cases.length + units(all).controls.length;
	return [
		"## Design-fixed outcome (second outcome; defined post hoc)",
		"",
		"**Pre-registration status.** This outcome was defined after the gone-or-changed results above came back null and inconclusive, so it is post hoc with respect to that history. Its definition (rules, margin, tie handling and primary row) was fixed in `src/research/design-fix.ts` and `docs/research/aposd-evaluation/design-fix.md` before it was run on this data, and was not tuned afterwards. The gone-or-changed outcome and its numbers are unchanged.",
		"",
		"Gone-or-changed is undirected churn: a reformat or an unrelated rewrite counts like a design fix. Design-fixed asks the directed question: did the unit's own rule metric move to the healthy side by at least a fixed margin (shallow-module: implementation per interface member, or the class inlined into other code; exception-density: handlers per module line, with handlers actually removed). The same rule is applied to flagged cases and to exempt controls, so a control that improves by the same margin counts too. Evidence that conflicts or sits near the margin is `ambiguous` and gets a model packet (written to JSONL; no model is called here). Ambiguous units count as not fixed in the primary row; the two rows below it bound that choice.",
		"",
		table(slices),
		"",
		"Category counts per arm (independent pairs, then every matched unit across nested windows):",
		"",
		counts(
			[
				{ label: "independent", ...units(independent) },
				{ label: "pooled", ...units(all) },
			],
			primary,
		),
		"",
		`Ambiguous: ${ambiguous(independent)} of ${units(independent).cases.length + units(independent).controls.length} independent units and ${ambiguous(all)} of ${total} pooled units. Their packets are in \`docs/research/aposd-evaluation/data/design-fix-packets.jsonl\`.`,
		"",
	].join("\n");
}
