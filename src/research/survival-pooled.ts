/**
 * Pooled analysis across windows and repositories (research only): the primary matched conditional
 * odds ratio, per-window and per-repository slices, the one-case-per-file and leave-one-repo-out
 * sensitivity analyses, and the mass-reformat detector (control-arm spike per repository window).
 */

import type { Matching } from "./survival.ts";
import { unitId } from "./survival.ts";
import { analyseSlice, type SliceResult, type UnitOutcome } from "./survival-analysis.ts";
import type { RepoRun } from "./survival-run.ts";

type Matched = Matching["matched"][number];

export interface Spike {
	run: string;
	repo: string;
	window: string;
	n: number;
	k: number;
	rate: number | null;
	/** Control rate of the other repositories in the same window. */
	others: number | null;
	spike: boolean;
}

export interface Pooled {
	primary: SliceResult;
	cohorts: SliceResult[];
	windows: SliceResult[];
	repos: SliceResult[];
	clustered: SliceResult[];
	leaveOneOut: Array<{ left: string; pooled: SliceResult; clustered: SliceResult }>;
	spikes: Spike[];
	/** The independent pairs (one case per file, one control each) behind the primary estimate. */
	independent: Matched[];
}

/** Controls at least this gone-or-changed, and this many times the other repositories', spike. */
export const SPIKE_RATE = 0.4;
export const SPIKE_RATIO = 2;
export const SPIKE_MIN_CONTROLS = 5;

const windowRank = (label: string): number => Number.parseInt(label, 10) || 0;

function keepOnePerFile(rows: readonly { m: Matched; repo: string; window: string }[]): Matched[] {
	const seen = new Set<string>();
	const ordered = [...rows].sort((a, b) => windowRank(b.window) - windowRank(a.window));
	return ordered.flatMap(({ m, repo }) => {
		const key = `${repo}\0${m.unit.path}`;
		if (seen.has(key)) return [];
		seen.add(key);
		return [m];
	});
}

function spikes(live: readonly RepoRun[], outcomes: ReadonlyMap<string, UnitOutcome>): Spike[] {
	const stat = (run: RepoRun) => {
		const controls = run.matching.matched.flatMap((m) => m.controls);
		return {
			n: controls.length,
			k: controls.filter((c) => outcomes.get(unitId(c))?.goneOrChanged).length,
		};
	};
	return live.map((run) => {
		const own = stat(run);
		const rest = live
			.filter((r) => r.meta.window === run.meta.window && r.meta.repo !== run.meta.repo)
			.map(stat);
		const n = rest.reduce((a, s) => a + s.n, 0);
		const others = n === 0 ? null : rest.reduce((a, s) => a + s.k, 0) / n;
		const rate = own.n === 0 ? null : own.k / own.n;
		const spike =
			rate !== null &&
			own.n >= SPIKE_MIN_CONTROLS &&
			rate >= SPIKE_RATE &&
			rate >= SPIKE_RATIO * (others ?? 0);
		return {
			run: run.id,
			repo: run.meta.repo,
			window: run.meta.window,
			...own,
			rate,
			others,
			spike,
		};
	});
}

export function buildPooled(
	runs: readonly RepoRun[],
	windowName: (label: string) => string = (label) => label,
): Pooled {
	const live = runs.filter((r) => r.excluded === null);
	const outcomes = new Map(live.flatMap((r) => [...r.outcomes]));
	const rows = live.flatMap((r) =>
		r.matching.matched.map((m) => ({
			m,
			repo: r.meta.repo,
			window: r.meta.window,
			cohort: r.meta.cohort,
		})),
	);
	const take = (pred: (x: (typeof rows)[number]) => boolean) => rows.filter(pred).map((x) => x.m);
	const slice = (label: string, pred: (x: (typeof rows)[number]) => boolean) =>
		analyseSlice(label, take(pred), outcomes);
	const clusteredOf = (label: string, pred: (x: (typeof rows)[number]) => boolean) =>
		analyseSlice(label, keepOnePerFile(rows.filter(pred)), outcomes);
	const labels = (pick: (x: (typeof rows)[number]) => string) =>
		[...new Set(rows.map(pick))].sort();
	const windows = labels((x) => x.window).sort((a, b) => windowRank(b) - windowRank(a));
	const cohorts = labels((x) => x.cohort);
	const repoNames = labels((x) => x.repo);
	const independent = keepOnePerFile(rows).map((m) => ({
		unit: m.unit,
		controls: m.controls.slice(0, 1),
	}));
	return {
		independent,
		primary: slice("all windows, all repositories", () => true),
		cohorts: cohorts.map((c) => slice(`${c} repositories`, (x) => x.cohort === c)),
		windows: windows.flatMap((w) => [
			slice(`${windowName(w)}, all`, (x) => x.window === w),
			...cohorts.map((c) =>
				slice(`${windowName(w)}, ${c}`, (x) => x.window === w && x.cohort === c),
			),
		]),
		repos: repoNames.map((r) => slice(r, (x) => x.repo === r)),
		clustered: [
			clusteredOf("one case per file, all", () => true),
			analyseSlice("one case per file, one control each", independent, outcomes),
			...cohorts.map((c) => clusteredOf(`one case per file, ${c}`, (x) => x.cohort === c)),
		],
		leaveOneOut: repoNames.map((left) => ({
			left,
			pooled: slice(`minus ${left}`, (x) => x.repo !== left),
			clustered: clusteredOf(`minus ${left}, one per file`, (x) => x.repo !== left),
		})),
		spikes: spikes(live, outcomes),
	};
}
