/** Markdown rendering of a survival run (research only). */

import { type Matching, type Unit, unitId } from "./survival.ts";
import { analyseSlice, onePerFile, type SliceResult } from "./survival-analysis.ts";
import type { RepoRun } from "./survival-run.ts";
import { OUTCOMES } from "./survival-text.ts";

export const pct = (x: number | null): string => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const ci = (i: { low: number; high: number }): string => `[${pct(i.low)}, ${pct(i.high)}]`;
const num = (x: number | null): string => (x === null ? "n/a" : x.toFixed(2));

export function armCell(a: SliceResult["cases"]): string {
	return `${a.k}/${a.n} = ${pct(a.rate)} ${ci(a.interval)}`;
}

export function oddsCell(s: SliceResult): string {
	const o = s.odds;
	const high = o.interval?.high == null ? "inf" : num(o.interval.high);
	const ratio = o.oddsRatio === null ? (o.caseOnly > 0 ? "inf" : "n/a") : num(o.oddsRatio);
	const range = o.interval === null ? "n/a" : `[${num(o.interval.low)}, ${high}]`;
	return `${ratio} ${range} (b=${o.caseOnly}, c=${o.controlOnly}, p=${o.pValue === null ? "n/a" : o.pValue.toFixed(3)})`;
}

export function sliceTable(slices: readonly SliceResult[]): string {
	const rows = slices.map(
		(s) =>
			`| ${s.label} | ${armCell(s.cases)} | ${armCell(s.controls)} | ${oddsCell(s)} | ${pct(s.minimumDetectableRate)} |`,
	);
	return [
		"| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |",
		"| --- | --- | --- | --- | --- |",
		...rows,
	].join("\n");
}

function actTable(slices: readonly SliceResult[]): string {
	const rows = slices.map((s) => {
		if (!s.actRef.available) return `| ${s.label} | unavailable | unavailable |`;
		const f = (a: SliceResult["actRef"]["cases"]) =>
			`${a.hits}/${a.n} = ${pct(a.rate)} ${ci(a.interval)}`;
		return `| ${s.label} | ${f(s.actRef.cases)} | ${f(s.actRef.controls)} |`;
	});
	return [
		"| slice | flagged ActRef-like | control ActRef-like |",
		"| --- | --- | --- |",
		...rows,
	].join("\n");
}

function outcomeCounts(runs: readonly RepoRun[]): string {
	const rows = runs.flatMap((run) => {
		if (run.excluded !== null) return [];
		const count = (units: readonly Unit[]) =>
			OUTCOMES.map((o) => units.filter((u) => run.outcomes.get(unitId(u))?.outcome === o).length);
		const cases = run.matching.matched.map((m) => m.unit);
		const controls = run.matching.matched.flatMap((m) => m.controls);
		return [
			`| ${run.id} | flagged | ${count(cases).join(" | ")} |`,
			`| ${run.id} | control | ${count(controls).join(" | ")} |`,
		];
	});
	return [
		`| repository | arm | ${OUTCOMES.join(" | ")} |`,
		`| --- | --- | ${OUTCOMES.map(() => "---").join(" | ")} |`,
		...rows,
	].join("\n");
}

function allMatched(runs: readonly RepoRun[], pick: (m: Matching["matched"][number]) => boolean) {
	return runs.flatMap((r) => r.matching.matched.filter(pick));
}

function allOutcomes(runs: readonly RepoRun[]) {
	return new Map(runs.flatMap((r) => [...r.outcomes]));
}

/** Pooled, per-kind, per-band and per-repository slices. */
export function buildSlices(runs: readonly RepoRun[]): {
	overall: SliceResult[];
	repos: SliceResult[];
	clustered: SliceResult;
} {
	const live = runs.filter((r) => r.excluded === null);
	const outcomes = allOutcomes(live);
	const slice = (label: string, pick: (m: Matching["matched"][number]) => boolean) =>
		analyseSlice(label, allMatched(live, pick), outcomes);
	return {
		overall: [
			slice("pooled", () => true),
			slice("shallow-module", (m) => m.unit.kind === "shallow-module"),
			slice("exception-density", (m) => m.unit.kind === "exception-density"),
			slice("band flag only (sanity arm)", (m) => m.unit.band === "flag"),
			slice("band needs-model only", (m) => m.unit.band === "needs-model"),
		],
		repos: live.map((r) => analyseSlice(r.id, r.matching.matched, outcomes)),
		clustered: analyseSlice(
			"pooled, one case per file",
			onePerFile(allMatched(live, () => true)),
			outcomes,
		),
	};
}

function actHits(runs: readonly RepoRun[]): string {
	const lines = runs.flatMap((run) =>
		run.matching.matched.flatMap((m) =>
			[
				...(run.outcomes.get(unitId(m.unit))?.actRef ?? []).map((h) => ({
					arm: "flagged",
					u: m.unit,
					h,
				})),
				...m.controls.flatMap((c) =>
					(run.outcomes.get(unitId(c))?.actRef ?? []).map((h) => ({ arm: "control", u: c, h })),
				),
			].map((x) => `- ${x.arm} \`${unitId(x.u)}\` ${x.h.sha.slice(0, 10)} ${x.h.subject}`),
		),
	);
	return lines.length === 0 ? "No commit subject or body matched the pattern." : lines.join("\n");
}

export interface ReportHeader {
	seed: string;
	generated: string;
}

export function renderSurvival(runs: readonly RepoRun[], header: ReportHeader): string {
	const { overall, repos, clustered } = buildSlices(runs);
	const excluded = runs.filter((r) => r.excluded !== null);
	const unmatched = runs.flatMap((r) => r.matching.unmatched);
	const cases = runs.flatMap((r) => r.matching.matched).length;
	const files = new Set(
		runs.flatMap((r) => r.matching.matched.map((m) => `${r.id}:${m.unit.path}`)),
	).size;
	const histories = runs
		.filter((r) => r.excluded === null)
		.map(
			(r) =>
				`- ${r.id}: ${r.history.available ? `deepened to ${r.history.tip?.slice(0, 10)}` : `unavailable (${r.history.reason})`}`,
		);
	const pooled = overall[0];
	const power = pooled?.minimumDetectableRate;
	return [
		"# Commit-history survival test",
		"",
		`Generated ${header.generated}; seed \`${header.seed}\`. Research only: nothing here feeds scoring.`,
		"",
		"Question: are units that triage flagged or routed to a model at the pin more often gone or substantially changed at a later checkout than matched unflagged units of the same repository? Gone-or-changed means removed, renamed or moved, merged or inlined, or substantially changed (normalised line Jaccard under 0.5 or a changed public set).",
		"",
		"## Result",
		"",
		sliceTable(overall),
		"",
		`${cases} matched cases in ${files} files; ${unmatched.length} flagged units had no control and are not in the table. Units in one file are not independent, so the clustered sensitivity row keeps one case per file:`,
		"",
		sliceTable([clustered]),
		"",
		"## Per repository",
		"",
		sliceTable(repos),
		"",
		"Outcome counts by arm:",
		"",
		outcomeCounts(runs),
		"",
		"## ActRef-like signal",
		"",
		"Commits in the window that touch the unit's file (for a class, also its lines as located at the tip by `git log -L`; a class already gone at the tip keeps its file-level hits) and whose subject or body matches the simplification pattern. The pattern is a keyword filter, so a hit is a lead to read, not a finding.",
		"",
		actTable(overall),
		"",
		"History per repository:",
		"",
		...histories,
		"",
		"Every hit:",
		"",
		actHits(runs),
		"",
		"## Excluded repositories",
		"",
		excluded.length === 0 ? "None." : excluded.map((r) => `- ${r.id}: ${r.excluded}`).join("\n"),
		"",
		"## Power and what this can show",
		"",
		`The window is about three months and the base rate of rework is low, so only very large effects are detectable. With ${pooled?.cases.n ?? 0} matched cases and a control rate of ${pct(pooled?.controls.rate ?? null)}, a two-sample comparison at 80% power and 5% significance can only distinguish a flagged rate of about ${pct(power ?? null)} or higher${power === null || power === undefined ? " (no rate up to 100% is detectable)" : ""}. An interval that includes 1 for the odds ratio is therefore uninformative, not evidence of no effect. A spike in the control arm would indicate mass reformatting rather than design rework.`,
		"",
		"This test can show an association between a flag and near-term rework, in direction only. It cannot show that flagged code is bad, cannot estimate precision, and does not replace labels; it is the second leg that the promotion bar asks for beside them.",
		"",
		"## Method notes",
		"",
		"- Units: eligible top-level classes (shallow-module) and production modules (exception-density) from the triage records at the pin. Controls are exempt units of the same repository and kind (modules need a function-level handler), within 25% sloc and the same path depth, up to three per case, drawn without replacement by seeded hash.",
		"- Odds ratio: over case-control pairs, caseOnly/controlOnly discordant counts with a Clopper-Pearson interval on the discordant share. Pairs that share a case are not independent; the clustered row is the safer reading.",
		"- Order of outcome classification: a unit whose owner is gone is renamed if the file maps in `git diff -M` or the class name occurs once elsewhere, then merged if 60% of its normalised lines appear in one other file, otherwise removed.",
		"- Checkouts: `/tmp/latest/<repo>` are depth-1 clones of the default branch; history comes from a separate temp clone deepened with `git fetch --shallow-since`.",
		"- Fetching the latest checkouts: `git clone --depth 1 <manifest remote> <latest-root>/<id>` for each repository; the manifest holds the remote and the pin. The history clone is fetched separately at run time, so its tip can be a few commits newer than the latest checkout that outcomes are read from.",
		"- Repositories where the pin equals the latest checkout have no window and are excluded, not counted as survivors.",
		"",
	].join("\n");
}
