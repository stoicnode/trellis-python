/**
 * Git-history evidence for the APOSD review (opt-in): change amplification,
 * per-file commit share, clone-group co-change and co-change without an import
 * edge. Pure over a history snapshot read earlier; "no co-change" is never
 * read as independence, only as undetermined.
 */

import type { EffectiveAposdConfig, Finding, MetricValue } from "../contract/index.ts";
import type { AposdHistory } from "./aposd-history-types.ts";
import type { CloneGroup } from "./duplication.ts";
import type { GraphEdge } from "./graph-types.ts";
import { metric } from "./metric-value.ts";

export const HISTORY_METRICS = [
	"aposd.history.change-amplification",
	"aposd.history.clone-groups-shared",
	"aposd.history.clone-groups-undetermined",
	"aposd.history.co-change-pairs",
	"aposd.history.commits",
] as const;

/** Starting values from the book and code-maat defaults; none is calibrated. */
export const HISTORY_THRESHOLDS = {
	sharedRuleMinCommits: 3,
	sharedRuleMinRatio: 0.5,
	couplingMinShared: 5,
	couplingMinDegree: 0.3,
} as const;

export interface HistoryInputs {
	files: readonly string[];
	history: AposdHistory | undefined;
	edges: readonly GraphEdge[];
	groups: readonly CloneGroup[];
	config: EffectiveAposdConfig["history"];
}

export interface HistoryAnalysis {
	metrics: MetricValue[];
	findings: Finding[];
	/** Share of window commits touching each analyzed file; empty when history is unusable. */
	commitShare: ReadonlyMap<string, number>;
}

function median(values: number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[mid] ?? null)
		: ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

const at = (line = 1) => ({ start: { line }, end: { line } });

interface CloneVerdict {
	finding: Finding;
	shared: boolean;
}

function cloneVerdict(
	group: CloneGroup,
	touches: ReadonlyMap<string, Set<string>>,
): CloneVerdict | null {
	const paths = [...new Set(group.members.map((member) => member.path))].sort();
	if (paths.length < 2) return null;
	const perCommit = new Map<string, number>();
	for (const path of paths)
		for (const sha of touches.get(path) ?? []) perCommit.set(sha, (perCommit.get(sha) ?? 0) + 1);
	const nAny = perCommit.size;
	const nTogether = [...perCommit.values()].filter((n) => n >= 2).length;
	const ratio = nAny === 0 ? 0 : nTogether / nAny;
	const shared =
		nAny >= HISTORY_THRESHOLDS.sharedRuleMinCommits &&
		ratio >= HISTORY_THRESHOLDS.sharedRuleMinRatio;
	const first = group.members.find((member) => member.path === paths[0]);
	const finding: Finding = {
		kind: "aposd.clone-co-change",
		path: paths[0] ?? "",
		range: first?.range ?? at(),
		summary: shared
			? `files of clone group ${group.id} changed in the same commits (${nTogether} of ${nAny}); the copies appear to share one rule`
			: `files of clone group ${group.id} have too little co-change evidence (${nTogether} of ${nAny} commits); not read as independent`,
		facts: {
			language: "any",
			ownerKey: `clone:${paths.join("|")}:${group.tokenCount}`,
			identityState: "identified",
			identityReason: null,
			verdict: shared ? "shared-rule" : "undetermined",
			commitsTouchingAny: nAny,
			commitsTouchingTogether: nTogether,
			ratio,
			files: paths,
			members: group.members.map((member) => ({
				path: member.path,
				startLine: member.range.start.line,
				endLine: member.range.end.line,
			})),
			granularity: "file",
			...HISTORY_THRESHOLDS,
		},
	};
	return { finding, shared };
}

function cloneFindings(groups: readonly CloneGroup[], touches: ReadonlyMap<string, Set<string>>) {
	const verdicts = groups.flatMap((group) => cloneVerdict(group, touches) ?? []);
	// Same files and size can hold several groups: number them in source order, never by line number,
	// so an unrelated edit that shifts lines keeps each group's identity.
	const seen = new Map<string, number>();
	for (const verdict of verdicts) {
		const base = String(verdict.finding.facts?.ownerKey);
		const ordinal = seen.get(base) ?? 0;
		seen.set(base, ordinal + 1);
		if (verdict.finding.facts !== undefined) verdict.finding.facts.ownerKey = `${base}#${ordinal}`;
	}
	return {
		findings: verdicts.map((v) => v.finding),
		shared: verdicts.filter((v) => v.shared).length,
		undetermined: verdicts.filter((v) => !v.shared).length,
	};
}

function countPairs(
	commits: AposdHistory["commits"],
	files: ReadonlySet<string>,
	maxFiles: number,
): { per: Map<string, number>; pairs: Map<string, number> } {
	const per = new Map<string, number>();
	const pairs = new Map<string, number>();
	for (const commit of commits.filter((c) => c.files.length <= maxFiles)) {
		const mine = commit.files.filter((file) => files.has(file)).sort();
		for (const file of mine) per.set(file, (per.get(file) ?? 0) + 1);
		for (const [i, a] of mine.entries())
			for (const b of mine.slice(i + 1))
				pairs.set(`${a}\0${b}`, (pairs.get(`${a}\0${b}`) ?? 0) + 1);
	}
	return { per, pairs };
}

function importLinks(edges: readonly GraphEdge[]): Set<string> {
	const linked = new Set<string>();
	for (const edge of edges)
		if (edge.resolution.status === "local") {
			linked.add(`${edge.from}\0${edge.resolution.target}`);
			linked.add(`${edge.resolution.target}\0${edge.from}`);
		}
	return linked;
}

function coChangeFindings(
	commits: AposdHistory["commits"],
	files: ReadonlySet<string>,
	edges: readonly GraphEdge[],
	maxFiles: number,
): Finding[] {
	const { per, pairs } = countPairs(commits, files, maxFiles);
	const linked = importLinks(edges);
	const findings: Finding[] = [];
	for (const [key, shared] of [...pairs].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
		const [a = "", b = ""] = key.split("\0");
		const degree = shared / (((per.get(a) ?? 0) + (per.get(b) ?? 0)) / 2);
		const coupled =
			shared >= HISTORY_THRESHOLDS.couplingMinShared &&
			degree >= HISTORY_THRESHOLDS.couplingMinDegree;
		if (!coupled || linked.has(key)) continue;
		findings.push({
			kind: "aposd.co-change-without-import",
			path: a,
			range: at(),
			summary: `${a} and ${b} changed together in ${shared} commits (${Math.round(degree * 100)}% coupling) with no import between them: possible shared knowledge`,
			facts: {
				language: "python",
				ownerKey: `pair:${a}|${b}`,
				identityState: "identified",
				identityReason: null,
				other: b,
				sharedCommits: shared,
				couplingDegree: Math.round(degree * 1000) / 1000,
				...HISTORY_THRESHOLDS,
			},
		});
	}
	return findings;
}

function unusable(history: AposdHistory | undefined, reason: string | undefined): HistoryAnalysis {
	const why = reason ?? history?.reason ?? "history not read";
	const detail = { history: history?.state ?? "not-requested" };
	return {
		metrics: HISTORY_METRICS.map((id) =>
			history === undefined
				? metric(id, "count", null, undefined, { detail })
				: metric(id, "count", null, why, { detail }),
		),
		findings: [],
		commitShare: new Map(),
	};
}

function fileTouches(
	history: AposdHistory,
	files: ReadonlySet<string>,
	maxFiles: number,
): { touches: Map<string, Set<string>>; evidence: Map<string, Set<string>>; sizes: number[] } {
	const touches = new Map<string, Set<string>>();
	const evidence = new Map<string, Set<string>>();
	const sizes: number[] = [];
	for (const commit of history.commits) {
		const mine = commit.files.filter((file) => files.has(file));
		for (const file of mine) touches.set(file, (touches.get(file) ?? new Set()).add(commit.sha));
		if (commit.files.length > maxFiles) continue;
		if (mine.length > 0) sizes.push(mine.length);
		// Co-change evidence: bulk commits and the commit that created a file are not independent edits.
		for (const file of mine.filter((f) => !commit.added.includes(f)))
			evidence.set(file, (evidence.get(file) ?? new Set()).add(commit.sha));
	}
	return { touches, evidence, sizes };
}

export function analyzeHistory(input: HistoryInputs): HistoryAnalysis {
	const { history } = input;
	if (history === undefined || history.state === "unavailable") return unusable(history, undefined);
	const files = new Set(input.files);
	const { touches, evidence, sizes } = fileTouches(history, files, input.config.maxFilesPerCommit);
	const clones = cloneFindings(input.groups, evidence);
	const pairs = coChangeFindings(
		history.commits,
		files,
		input.edges,
		input.config.maxFilesPerCommit,
	);
	const reason = history.state === "incomplete" ? history.reason : undefined;
	const detail = {
		history: history.state,
		windowDays: history.windowDays,
		head: history.head,
		granularity: "file",
	};
	const count = (id: string, value: number | null, unit = "count"): MetricValue =>
		metric(id, unit, value, reason, { detail });
	return {
		metrics: [
			count("aposd.history.change-amplification", median(sizes), "files"),
			count("aposd.history.clone-groups-shared", clones.shared),
			count("aposd.history.clone-groups-undetermined", clones.undetermined),
			count("aposd.history.co-change-pairs", pairs.length),
			count("aposd.history.commits", history.commits.length),
		],
		findings: [...clones.findings, ...pairs],
		commitShare: new Map(
			[...touches].map(([file, shas]) => [file, shas.size / Math.max(1, history.commits.length)]),
		),
	};
}
