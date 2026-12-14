/**
 * Report section for the design-fixed outcome (research only): the matched odds of a design fix
 * beside gone-or-changed, a baseline-matched sensitivity row and a directional net row against
 * regression to the mean, category counts per arm, and the ambiguous count. The outcome is one
 * definition for flagged cases and controls (src/research/design-fix.ts).
 */

import { createHash } from "node:crypto";
import { CATEGORIES, type Category, packetsJsonl, VANISHED_NOTE } from "./design-fix.ts";
import { type Matching, type Unit, unitId } from "./survival.ts";
import { analyseSlice, type SliceResult, type UnitOutcome } from "./survival-analysis.ts";
import type { Pooled } from "./survival-pooled.ts";
import { oddsCell, pct } from "./survival-report.ts";
import type { RepoRun } from "./survival-run.ts";
import { conditionalOdds } from "./survival-stats.ts";

type Matched = Matching["matched"][number];

const categoryOf = (u: Unit, outcomes: ReadonlyMap<string, UnitOutcome>): Category | null =>
	outcomes.get(unitId(u))?.design?.category ?? null;

/** Fewer discordant pairs than this cannot carry an estimate. */
export const MIN_DISCORDANT = 10;
/** A minimum detectable flagged rate above this is too coarse to read a null as no effect. */
export const COARSE_DETECTABLE_RATE = 0.25;
/** The baseline-matched strict row needs this many pairs, else the fallback row is used. */
export const MIN_BASELINE_PAIRS = 30;
const WORST_QUANTILE = 0.75;
/** A quantile over fewer exempt units than this is degenerate: the group cannot define a worst quartile. */
export const MIN_EXEMPT_GROUP = 4;

/** The sentence beside the primary row, generated from its numbers. */
export function interpretation(s: SliceResult): string {
	const discordant = s.odds.caseOnly + s.odds.controlOnly;
	const detectable = s.minimumDetectableRate;
	const few = discordant < MIN_DISCORDANT;
	const coarse = detectable === null || detectable > COARSE_DETECTABLE_RATE;
	const seen = `${discordant} discordant pair${discordant === 1 ? "" : "s"} (b=${s.odds.caseOnly}, c=${s.odds.controlOnly}) and a minimum detectable flagged rate of ${pct(detectable)}`;
	if (few || coarse)
		return `Interpretation: ${seen}; with ${few ? `fewer than ${MIN_DISCORDANT} discordant pairs` : "a coarse minimum detectable rate"} this row is uninformative, not evidence of no effect.`;
	return `Interpretation: ${seen}; enough pairs to read the interval as an estimate, subject to the regression-to-the-mean caveat below.`;
}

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
				.flatMap(([, o]) => (o.design === undefined ? [] : [o.design])),
		),
	);
}

const seededHash = (seed: string, a: string, b: string): string =>
	createHash("sha256").update(`${seed}\0${a}\0${b}`).digest("hex");

const groupKey = (u: Unit): string => `${u.repository}\0${u.kind}`;

export interface BaselineMatched {
	/** Pairs whose control sits in the worst quartile of exempt units of its kind and repository. */
	strict: Matched[];
	/** Pairs the old at-or-above rule admitted that the group-size and strict-tie rules drop. */
	droppedBySmallGroup: number;
	droppedByTies: number;
	/** Each case with the matched control nearest the flag boundary on the pin metric. */
	fallback: Matched[];
}

/**
 * Baseline-matched sensitivity pairs against regression to the mean. Units are ordered by their pin
 * metric as a badness (higher is worse) within one repository window and kind. The worst quartile
 * of exempt units starts at the nearest-rank 75th percentile of badness; a group needs at least
 * `MIN_EXEMPT_GROUP` exempt units and a control must sit strictly above that cutoff, so ties and
 * tiny groups cannot qualify a pair. The flag boundary is the
 * healthiest pin metric among the flagged units of that group. The fallback picks, from the case's
 * matched controls (up to three, same size band and depth), the one nearest that boundary, ties by
 * seeded hash, so the whole construction is deterministic.
 */
export function baselineMatched(
	runs: readonly RepoRun[],
	independent: readonly Matched[],
	all: readonly Matched[],
	seed: string,
): BaselineMatched {
	const badness = new Map(runs.flatMap((r) => [...r.pinBadness]));
	const exempt = new Map<string, number[]>();
	const boundary = new Map<string, number>();
	for (const unit of runs.flatMap((r) => r.units)) {
		const b = badness.get(unitId(unit));
		if (b === undefined) continue;
		if (unit.band === "exempt")
			exempt.set(groupKey(unit), [...(exempt.get(groupKey(unit)) ?? []), b]);
		else boundary.set(groupKey(unit), Math.min(boundary.get(groupKey(unit)) ?? b, b));
	}
	const threshold = (u: Unit): { cut: number | undefined; size: number } => {
		const sorted = [...(exempt.get(groupKey(u)) ?? [])].sort((x, y) => x - y);
		return { cut: sorted[Math.ceil(WORST_QUANTILE * sorted.length) - 1], size: sorted.length };
	};
	let droppedBySmallGroup = 0;
	let droppedByTies = 0;
	const matchedControls = new Map(all.map((m) => [unitId(m.unit), m.controls]));
	const strict = independent.filter((m) => {
		const control = m.controls[0];
		const b = control === undefined ? undefined : badness.get(unitId(control));
		const { cut, size } = control === undefined ? { cut: undefined, size: 0 } : threshold(control);
		if (b === undefined || cut === undefined || b < cut) return false;
		if (size < MIN_EXEMPT_GROUP) droppedBySmallGroup++;
		else if (b === cut) droppedByTies++;
		return size >= MIN_EXEMPT_GROUP && b > cut;
	});
	const fallback = independent.flatMap((m): Matched[] => {
		const edge = boundary.get(groupKey(m.unit));
		const near = (matchedControls.get(unitId(m.unit)) ?? m.controls)
			.filter((c) => badness.has(unitId(c)))
			.sort(
				(a, b) =>
					Math.abs((badness.get(unitId(a)) ?? 0) - (edge ?? 0)) -
						Math.abs((badness.get(unitId(b)) ?? 0) - (edge ?? 0)) ||
					(seededHash(seed, unitId(m.unit), unitId(a)) < seededHash(seed, unitId(m.unit), unitId(b))
						? -1
						: 1),
			);
		const pick = near[0];
		return edge === undefined || pick === undefined ? [] : [{ unit: m.unit, controls: [pick] }];
	});
	return { strict, droppedBySmallGroup, droppedByTies, fallback };
}

interface Tally {
	n: number;
	fixed: number;
	worsened: number;
}

const tally = (units: readonly Unit[], outcomes: ReadonlyMap<string, UnitOutcome>): Tally => ({
	n: units.length,
	fixed: units.filter((u) => categoryOf(u, outcomes) === "fixed").length,
	worsened: units.filter((u) => categoryOf(u, outcomes) === "worsened").length,
});

const score = (u: Unit, outcomes: ReadonlyMap<string, UnitOutcome>): number => {
	const c = categoryOf(u, outcomes);
	return c === "fixed" ? 1 : c === "worsened" ? -1 : 0;
};

/**
 * Directional net per arm (fixed minus worsened) and a sign test over the per-pair net score
 * (case score minus control score, each +1 fixed, -1 worsened, 0 otherwise).
 */
function netTable(
	rows: ReadonlyArray<{ label: string; pairs: readonly Matched[] }>,
	outcomes: ReadonlyMap<string, UnitOutcome>,
): string {
	const arm = (t: Tally) =>
		`${t.fixed} fixed, ${t.worsened} worsened, net ${t.fixed - t.worsened >= 0 ? "+" : ""}${t.fixed - t.worsened} of ${t.n}`;
	return [
		"| slice | flagged | control | pairs where flagged net is higher / lower / equal | sign-test p |",
		"| --- | --- | --- | --- | --- |",
		...rows.map(({ label, pairs }) => {
			const known = pairs.filter(
				(m) => outcomes.has(unitId(m.unit)) && m.controls.every((c) => outcomes.has(unitId(c))),
			);
			let up = 0;
			let down = 0;
			for (const m of known)
				for (const c of m.controls) {
					const d = score(m.unit, outcomes) - score(c, outcomes);
					if (d > 0) up++;
					if (d < 0) down++;
				}
			const total = known.reduce((a, m) => a + m.controls.length, 0);
			const p = conditionalOdds(up, down).pValue;
			return `| ${label} | ${arm(
				tally(
					known.map((m) => m.unit),
					outcomes,
				),
			)} | ${arm(
				tally(
					known.flatMap((m) => m.controls),
					outcomes,
				),
			)} | ${up} / ${down} / ${total - up - down} | ${p === null ? "n/a" : p.toFixed(3)} |`;
		}),
	].join("\n");
}

export function renderDesignFixed(
	runs: readonly RepoRun[],
	p: Pooled,
	seed = "survival-1",
): string {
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
	const base = baselineMatched(live, known(independent), known(all), seed);
	const strictShort = base.strict.length < MIN_BASELINE_PAIRS;
	const main = analyseSlice(
		"independent: one case per file, one control each (PRIMARY)",
		known(independent),
		primary,
	);
	const slices = [
		main,
		analyseSlice(
			"independent, baseline-matched: control in the worst quartile of its kind and repository",
			base.strict,
			primary,
		),
		...(strictShort
			? [
					analyseSlice(
						"independent, baseline-matched fallback: matched control nearest the flag boundary",
						base.fallback,
						primary,
					),
				]
			: []),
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
	const vanished = (m: readonly Matched[]) => {
		const u = units(m);
		const gone = (xs: readonly Unit[]) =>
			xs.filter(
				(x) =>
					categoryOf(x, primary) === "ambiguous" &&
					runs.some((r) => r.outcomes.get(unitId(x))?.design?.evidence.note === VANISHED_NOTE),
			).length;
		return { flagged: gone(u.cases), control: gone(u.controls) };
	};
	const gone = vanished(known(independent));
	const goneAll = vanished(all);
	const total = units(all).cases.length + units(all).controls.length;
	return [
		"## Design-fixed outcome (second outcome; defined post hoc)",
		"",
		"**Status.** This outcome was defined after the gone-or-changed results above came back null and inconclusive, so it is post hoc with respect to that history, and it is not pre-registered. The definition (rules, margin, tie handling and primary row) was written before the data run, but this is not independently verifiable from the history: the rules, the code and the results landed in one commit. The rules were then revised after a review of those first results (the triage band was removed from the verdict, the fixed rule gained guards against renames, file splits and reformatting, and the sensitivity and net rows below were added), so the final definition is not blind to the data. The gone-or-changed outcome and its numbers are unchanged.",
		"",
		"Gone-or-changed is undirected churn: a reformat or an unrelated rewrite counts like a design fix. Design-fixed asks the directed question: did the unit's own rule metric move to the healthy side by at least a fixed margin (shallow-module: implementation per interface member, with the interface or decisions changed, or the class inlined into functions or an existing class; exception-density: handlers per module line, with the handler count itself down by the margin and the handlers not simply moved to another file). One definition is applied to flagged cases and to exempt controls, and the triage band is recorded as evidence but never enters the verdict. Evidence that conflicts or sits near the margin is `ambiguous` and gets a model packet (written to JSONL; no model is called here). Ambiguous units count as not fixed in the primary row; the ambiguous-dropped and ambiguous-counted-as-fixed rows bound that choice.",
		"",
		table(slices),
		"",
		interpretation(main),
		"",
		`Ambiguous because the triage record vanished at the latest checkout, among the primary row's independent pairs: ${gone.flagged} flagged and ${gone.control} control units (counted as not fixed).`,
		"",
		"**Regression to the mean.** Flagged cases were selected for an extreme (unhealthy) metric value at the pin, while controls were matched on size and path depth only, not on the metric. Extreme units tend to move back toward the middle with no design change, so cases have more room to improve and controls more room to worsen; that favours the flagged arm in the fixed comparison, and the fixed and worsened counts below show whether the arms differ in that direction. Applying one definition to both arms makes the rule symmetric in form, not in effect: it does not remove this bias. The rows here are partial checks, not corrections. The baseline-matched rows compare each case with a control from the unhealthy end of its exempt group (or, in the fallback, nearest the flag boundary), and the net rows compare fixed minus worsened per arm, which regression to the mean alone would be expected to push in opposite directions for the two arms. Neither can show the effect is absent, and neither identifies a causal design effect.",
		"",
		`Baseline-matched construction (deterministic, seed \`${seed}\`). The pin metric of every unit (depthRatio for shallow-module, handlers per module line for exception-density) is read as a badness, higher meaning worse. Within one repository window and kind, the worst quartile of exempt units starts at the nearest-rank 75th percentile of that badness. The strict row keeps the independent pairs whose paired control is strictly above it, in a group of at least ${MIN_EXEMPT_GROUP} exempt units (${base.strict.length} of ${known(independent).length} pairs). A plain at-or-above rule would also have admitted ${base.droppedBySmallGroup} pair${base.droppedBySmallGroup === 1 ? "" : "s"} only because their group is smaller than ${MIN_EXEMPT_GROUP} and ${base.droppedByTies} only because the control ties the cutoff. ${strictShort ? `That is fewer than ${MIN_BASELINE_PAIRS} pairs, so the fallback row is also shown and is the one to read: it keeps every independent case and replaces its control with the one of the case's matched controls (up to three, within 25% size and the same depth) whose pin metric is nearest the flag boundary, taken as the healthiest pin metric among the flagged units of that kind and repository window; ties go to the seeded hash (${base.fallback.length} pairs).` : "It has enough pairs, so the fallback row is not used."}`,
		"",
		"Directional net (fixed minus worsened) per arm over the same pairs. The sign test counts pairs where the flagged unit's net score (+1 fixed, -1 worsened, 0 otherwise) is higher or lower than its control's, ties dropped; fixed and worsened counts are shown side by side because a gain in one that is matched by a loss in the other is not a design effect.",
		"",
		netTable(
			[
				{ label: "independent (PRIMARY pairs)", pairs: known(independent) },
				{
					label: strictShort
						? "independent, baseline-matched fallback"
						: "independent, baseline-matched",
					pairs: strictShort ? base.fallback : base.strict,
				},
			],
			primary,
		),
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
		`Ambiguous: ${ambiguous(independent)} of ${units(independent).cases.length + units(independent).controls.length} independent units and ${ambiguous(all)} of ${total} pooled units. Units whose triage record vanished at the latest checkout (an interface shrinking below the shallow-module minimum, a class made private) are ambiguous too: ${gone.flagged} flagged and ${gone.control} control independent units (${goneAll.flagged} flagged and ${goneAll.control} control pooled), of the ambiguous counts in the table above. Their packets are in \`docs/research/aposd-evaluation/data/design-fix-packets.jsonl\`.`,
		"",
	].join("\n");
}
