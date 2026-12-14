/** Markdown rendering of the multi-window, multi-repository survival run (research only). */

import { unitId } from "./survival.ts";
import type { SliceResult } from "./survival-analysis.ts";
import { renderDesignFixed } from "./survival-design-report.ts";
import type { DedupedWindow, RunFailure } from "./survival-orchestrate.ts";
import {
	buildPooled,
	type Pooled,
	SPIKE_MIN_CONTROLS,
	SPIKE_RATE,
	SPIKE_RATIO,
} from "./survival-pooled.ts";
import { oddsCell, pct, sliceTable } from "./survival-report.ts";
import type { RepoRun } from "./survival-run.ts";
import { OUTCOMES } from "./survival-text.ts";

const short = (sha: string): string => sha.slice(0, 10);
const day = (iso: string): string => iso.slice(0, 10);

function checkouts(runs: readonly RepoRun[]): string {
	const rows = runs.map((r) => {
		const months =
			r.meta.latestDate === null
				? NaN
				: (Date.parse(r.meta.latestDate) - Date.parse(r.input.pinDate)) / (30.44 * 86_400_000);
		return `| ${r.meta.repo} | ${r.meta.cohort} | ${r.meta.window} | ${r.input.scope} | ${short(r.input.pin)} ${day(r.input.pinDate)} | ${short(r.input.latestSha)} ${r.meta.latestDate === null ? "" : day(r.meta.latestDate)} | ${Number.isNaN(months) ? "n/a" : months.toFixed(1)} | ${r.excluded ?? `${r.matching.matched.length} cases / ${r.matching.unmatched.length} unmatched`} |`;
	});
	return [
		"| repository | cohort | window | scope | old pin | latest | months elapsed | cases |",
		"| --- | --- | --- | --- | --- | --- | --- | --- |",
		...rows,
	].join("\n");
}

const MONTH_MS = 30.44 * 86_400_000;

/** Months from a run's old pin to the tip it is measured at; null when the tip date is unknown. */
function monthsToTip(run: RepoRun): number | null {
	if (run.meta.latestDate === null) return null;
	return (Date.parse(run.meta.latestDate) - Date.parse(run.input.pinDate)) / MONTH_MS;
}

/** The label of each window with the span of months its old pins actually sit before the tip. */
export function windowNamer(runs: readonly RepoRun[]): (label: string) => string {
	const spans = new Map<string, { low: number; high: number }>();
	for (const run of runs) {
		const months = run.excluded === null ? monthsToTip(run) : null;
		if (months === null) continue;
		const at = spans.get(run.meta.window);
		spans.set(run.meta.window, {
			low: Math.min(at?.low ?? months, months),
			high: Math.max(at?.high ?? months, months),
		});
	}
	return (label) => {
		const span = spans.get(label);
		return span === undefined
			? label
			: `${label} (${span.low.toFixed(1)}-${span.high.toFixed(1)} months before the tip)`;
	};
}

/** Whether the interval clears 1 as printed: a lower bound that prints 1.00 is not "excluding 1". */
export function intervalReading(s: SliceResult): string {
	const low = s.odds.interval?.low ?? null;
	if (low === null) return "no discordant pairs, so no interval";
	if (low > 1 && Number(low.toFixed(2)) > 1) return "the interval lies above 1";
	if (low > 1) return "the lower bound prints as 1.00, borderline: do not read it as clearing 1";
	return "the interval includes 1";
}

function estimateLine(label: string, s: SliceResult): string {
	return `- ${label}: ${oddsCell(s)}; ${intervalReading(s)}; ${s.cases.n} cases, control rate ${pct(s.controls.rate)}, minimum detectable flagged rate ${pct(s.minimumDetectableRate)}.`;
}

/** Repositories whose removal moves the pooled interval from above 1 to including it. */
function dependsOn(p: Pooled): Pooled["leaveOneOut"] {
	const clears = (s: SliceResult): boolean => (s.odds.interval?.low ?? 0) > 1;
	return clears(p.primary) ? p.leaveOneOut.filter((l) => !clears(l.pooled)) : [];
}

/** How many slices the report computes: each is a separate test and none is corrected. */
export function sliceCount(p: Pooled): number {
	return (
		1 +
		p.cohorts.length +
		p.windows.length +
		p.repos.length +
		p.clustered.length +
		2 * p.leaveOneOut.length
	);
}

/** The sentence on which repositories carry the pooled effect (the two largest shifts in full). */
function dependence(p: Pooled, dependent: Pooled["leaveOneOut"]): string {
	if (dependent.length === 0)
		return "The pooled row does not depend on any single repository: removing any one leaves its interval on the same side of 1.";
	const ranked = [...dependent].sort(
		(a, b) => (a.pooled.odds.oddsRatio ?? 0) - (b.pooled.odds.oddsRatio ?? 0),
	);
	const full = ranked.slice(0, 2).map((l) => `without ${l.left} it is ${oddsCell(l.pooled)}`);
	const rest = ranked.slice(2).map((l) => l.left);
	const low = p.primary.odds.interval?.low.toFixed(2) ?? "n/a";
	return `The pooled effect depends on single repositories: its lower bound is ${low}, so removing any of ${dependent.length} repositories lets the interval include 1. The two largest shifts: ${full.join("; ")}.${rest.length === 0 ? "" : ` Removing ${rest.join(", ")} also pushes the lower bound just below 1.`} See the leave-one-out table.`;
}

function verdict(p: Pooled, context: Context): string {
	const independent = p.clustered[1];
	const dependent = dependsOn(p);
	const first = p.windows.find((w) => w.label === `${context.firstWindow}, manifest`);
	return [
		independent === undefined
			? "- Independent estimate: unavailable (no matched cases)."
			: estimateLine(
					"**Independent estimate (the only one): one case per file, one control each**",
					independent,
				),
		"",
		"The next two rows are not independent and are context, not confirmation:",
		"",
		estimateLine("Pooled over nested windows (the windows share files and cases)", p.primary),
		...p.clustered
			.slice(0, 1)
			.map((s) =>
				estimateLine(
					"One case per file with every matched control (a case's controls are shared pairs)",
					s,
				),
			),
		"",
		dependence(p, dependent),
		"",
		`History of this test: the first run was the manifest pin alone (${first === undefined ? "see the 3m manifest row" : oddsCell(first)}), a null result. The additional windows and the ${context.extraRepos} survival-only repositories were added after that result, so the pooled and cohort numbers are post-hoc and the window and repository choices were not fixed in advance.`,
		"",
		`Multiplicity: this report computes ${sliceCount(p)} slices (primary, cohort, window, window by cohort, per repository, one-per-file, leave-one-out) and corrects for none; at the 5% level about ${(sliceCount(p) * 0.05).toFixed(1)} would show p < 0.05 by chance if every effect were null. The cohort split, the window slices and the per-repository slices are EXPLORATORY and post-hoc.`,
	].join("\n");
}

interface Context {
	firstWindow: string;
	extraRepos: number;
}

function looTable(p: Pooled): string {
	const rows = p.leaveOneOut.map(
		(l) =>
			`| ${l.left} | ${oddsCell(l.pooled)} | ${l.clustered.cases.n} | ${oddsCell(l.clustered)} |`,
	);
	return [
		"| left out | pooled odds ratio | clustered cases | clustered odds ratio |",
		"| --- | --- | --- | --- |",
		...rows,
	].join("\n");
}

function spikeTable(p: Pooled, name: (w: string) => string): string {
	const rows = p.spikes
		.filter((s) => s.n > 0)
		.map(
			(s) =>
				`| ${s.repo} | ${name(s.window)} | ${s.k}/${s.n} | ${pct(s.rate)} | ${pct(s.others)} | ${s.spike ? "SPIKE" : ""} |`,
		);
	return [
		"| repository | window | control gone-or-changed | rate | other repos, same window | mass-reformat? |",
		"| --- | --- | --- | --- | --- | --- |",
		...rows,
	].join("\n");
}

function outcomeCounts(runs: readonly RepoRun[], name: (w: string) => string): string {
	const live = runs.filter((r) => r.excluded === null);
	const keys = [...new Set(live.map((r) => `${r.meta.cohort}\0${r.meta.window}`))].sort();
	const tally = (mine: readonly RepoRun[], arm: "case" | "control") =>
		OUTCOMES.map(
			(o) =>
				mine.flatMap((r) => unitsOf(r, arm).filter((u) => r.outcomes.get(unitId(u))?.outcome === o))
					.length,
		);
	const rows = keys.flatMap((key) => {
		const [cohort = "", window = ""] = key.split("\0");
		const mine = live.filter((r) => r.meta.cohort === cohort && r.meta.window === window);
		return [
			`| ${cohort} | ${name(window)} | flagged | ${tally(mine, "case").join(" | ")} |`,
			`| ${cohort} | ${name(window)} | control | ${tally(mine, "control").join(" | ")} |`,
		];
	});
	return [
		`| cohort | window | arm | ${OUTCOMES.join(" | ")} |`,
		`| --- | --- | --- | ${OUTCOMES.map(() => "---").join(" | ")} |`,
		...rows,
	].join("\n");
}

function unitsOf(run: RepoRun, arm: "case" | "control") {
	return run.matching.matched.flatMap((m) => (arm === "case" ? [m.unit] : m.controls));
}

function actTable(slices: readonly SliceResult[]): string {
	const f = (a: SliceResult["actRef"]["cases"]) => `${a.hits}/${a.n} = ${pct(a.rate)}`;
	return [
		"| slice | flagged ActRef-like | control ActRef-like |",
		"| --- | --- | --- |",
		...slices.map((s) => `| ${s.label} | ${f(s.actRef.cases)} | ${f(s.actRef.controls)} |`),
	].join("\n");
}

function failureList(failures: readonly RunFailure[]): string {
	if (failures.length === 0) return "Fetch failures: none.";
	return `Fetch failures:\n\n${failures.map((f) => `- ${f.repo} (${f.step}): ${f.class}: ${f.message}`).join("\n")}`;
}

export interface PooledHeader {
	seed: string;
	generated: string;
	failures: readonly RunFailure[];
	/** Windows whose old pin repeated an earlier window's and so were not run twice. */
	deduped?: readonly DedupedWindow[];
	/** The latest commits were pinned from a tips file, not read as the default-branch tip. */
	tipsPinned?: boolean;
}

export function renderPooledSurvival(runs: readonly RepoRun[], header: PooledHeader): string {
	const live = runs.filter((r) => r.excluded === null);
	const name = windowNamer(runs);
	const p = buildPooled(runs, name);
	const excluded = runs.filter((r) => r.excluded !== null);
	const unmatched = live.flatMap((r) => r.matching.unmatched).length;
	const repos = new Set(live.map((r) => r.meta.repo)).size;
	const contributing = new Set(
		live.filter((r) => r.matching.matched.length > 0).map((r) => r.meta.repo),
	).size;
	const extraRepos = new Set(live.filter((r) => r.meta.cohort === "extra").map((r) => r.meta.repo))
		.size;
	const windows = [...new Set(live.map((r) => r.meta.window))];
	const firstWindow = windows.find((w) => w === "3m") ?? windows.at(-1) ?? "3m";
	const one = p.clustered[1] ?? p.primary;
	const deduped = header.deduped ?? [];
	return [
		"# Commit-history survival test",
		"",
		`Generated ${header.generated}; seed \`${header.seed}\`. Research only: nothing here feeds scoring.`,
		"",
		"Question: are units that triage flagged or routed to a model at an old pin more often gone or substantially changed at the latest default-branch checkout than matched unflagged units of the same repository? Gone-or-changed means removed, renamed or moved, merged or inlined, or substantially changed (normalised line Jaccard under 0.5 or a changed public set).",
		"",
		"## Result",
		"",
		verdict(p, { firstWindow: name(firstWindow), extraRepos }),
		"",
		`${repos} repositories were tested, but only ${contributing} contribute matched cases (the rest had no flagged unit with a control); ${live.length} repository-windows, ${p.primary.cases.n} matched cases in the pooled row, counted over nested windows (${unmatched} flagged units had no control and are not counted). The independent row uses ${one.cases.n} cases.`,
		"",
		"### Pooled (not independent)",
		"",
		sliceTable([p.primary]),
		"",
		"### Cohort split (EXPLORATORY, post-hoc)",
		"",
		"Manifest repositories carry the original calibration pins; extra repositories were added after the first null result, with a reference commit three months before their tip. A difference between the cohorts is a lead, not a finding.",
		"",
		sliceTable(p.cohorts),
		"",
		"### One case per file (the longest window wins)",
		"",
		"Only the `one control each` row is independent. The other rows keep every matched control, so a case contributes several pairs that share it.",
		"",
		sliceTable(p.clustered),
		"",
		"### Leave one repository out",
		"",
		looTable(p),
		"",
		renderDesignFixed(runs, p, header.seed),
		"## Per window (EXPLORATORY, post-hoc)",
		"",
		"Window labels name how the old pin was chosen; the span is how far before the tip the pins actually sit, which differs by repository. The 3m window is the manifest pin itself, so its span is the pin's own age.",
		"",
		sliceTable(p.windows),
		"",
		"## Per repository (EXPLORATORY, post-hoc; windows pooled)",
		"",
		sliceTable(p.repos),
		"",
		"## Mass-reformat detector",
		"",
		`A repository-window is flagged when its control arm has at least ${SPIKE_MIN_CONTROLS} units, a gone-or-changed rate of at least ${pct(SPIKE_RATE)}, and at least ${SPIKE_RATIO} times the control rate of the other repositories in the same window. A mass reformat, relayout or relicensing churns controls as readily as flagged units, so a spike means the repository's flagged-versus-control contrast reads churn rather than design rework.`,
		"",
		spikeTable(p, name),
		"",
		"## ActRef-like signal",
		"",
		"Commits between the old pin and the tip that touch the unit's file (for a class, also its lines) and whose subject or body matches the simplification keyword pattern. A hit is a lead to read, not a finding.",
		"",
		actTable([p.primary, ...p.clustered.slice(0, 1)]),
		"",
		"## Outcome counts by arm",
		"",
		outcomeCounts(runs, name),
		"",
		"## Checkouts and commits",
		"",
		`Each repository is one blobless clone under the work directory; old trees and the latest tree are exported from it with \`git archive\`. ${header.tipsPinned === true ? "Latest is the commit pinned for each repository in the tips file (re-run with the same file for the same checkouts)." : "Latest is the default-branch tip at clone time."}`,
		"",
		checkouts(runs),
		"",
		"## Failures and exclusions",
		"",
		failureList(header.failures),
		"",
		excluded.length === 0
			? "No window was excluded for equal pin and latest."
			: `Excluded windows:\n\n${excluded.map((r) => `- ${r.id}: ${r.excluded}`).join("\n")}`,
		"",
		deduped.length === 0
			? "No window repeated an earlier window's old pin."
			: `Windows whose old pin was the same commit as an earlier window's, run once:\n\n${deduped.map((d) => `- ${d.repo} (${d.scope}) ${d.window} = ${d.sameAs}`).join("\n")}`,
		"",
		"## Power and what this can show",
		"",
		`With ${one.cases.n} independent cases (one per file, one control each) and a control rate of ${pct(one.controls.rate)}, a two-sample comparison at 80% power and 5% significance distinguishes ${one.minimumDetectableRate === null ? "no flagged rate up to 100%" : `a flagged rate of about ${pct(one.minimumDetectableRate)} or higher`}; the pooled row, which counts nested windows, reaches ${pct(p.primary.minimumDetectableRate)} only by double counting. An odds-ratio interval that includes 1 is uninformative at that power, not evidence of no effect; an interval above 1 is an association between a flag and later rework, not evidence the flagged code is bad, and it does not replace labels.`,
		"",
		"## Method notes",
		"",
		"- Units, controls and outcome classes are as in the single-window test: eligible top-level classes (shallow-module) and production modules (exception-density) from the triage records at the old pin; controls are exempt units of the same repository and kind (modules need a function-level handler), within 25% sloc and the same path depth, up to three per case, drawn without replacement by seeded hash.",
		"- Windows: the manifest pin is the reference commit; the 24m and 12m old pins are the newest commit on the default branch at or before the reference date minus 24 and 12 months; 3m is the manifest pin itself. Survival-only repositories use the commit three months before the tip as the reference. Every window ends at the default-branch tip of one clone, so the months to the tip exceed the label; the span in each window name is the observed range.",
		"- Odds ratio: over case-control pairs, caseOnly/controlOnly discordant counts with a Clopper-Pearson interval on the discordant share. Pairs that share a case, and cases that share a file or recur in nested windows, are not independent; only the one-per-file, one-control-each row is an independent estimate, and the leave-one-repository-out rows show how much a single repository carries.",
		"- Survival-only repositories come from `corpus/python-calibration/survival-extra-manifest.json`; they are read in place for this analysis, are their own cohort in every table, and are never part of the gold benchmark tune or held-out sets.",
		"- Triage runs on the old tree with the same reader as at the manifest pin; no model runs anywhere.",
		"",
	].join("\n");
}
