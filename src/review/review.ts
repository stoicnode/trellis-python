/**
 * Deterministic APOSD review of a saved audit report (SPEC §12 `trellis review`):
 * rule decisions with trails, the gate classification of a change, the
 * exemption ledger and a priority ranking. No model and no audit runs here; the
 * result is a separate artifact that never touches the sloppiness index.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadReportArtifact } from "../compare/load.ts";
import { loadAuditConfigFile } from "../config/index.ts";
import type { AuditReport, Finding } from "../contract/index.ts";
import { type ChangedFile, classifyChange, type GateResult, hasDesignNote } from "./gate.ts";
import { readChange, readRecentCommits } from "./git-diff.ts";
import { buildLedger, type CommitDiff, type LedgerEntry } from "./ledger.ts";
import { type RuffEvidence, runRuff } from "./ruff.ts";
import { type Decision, decide, type Outcome, type Rule, ruleDigest } from "./rules.ts";
import { DEFAULT_RULES } from "./rules-default.ts";

export const REVIEW_VERSION = "1.0.0";

export interface ReviewedFinding {
	kind: string;
	path: string;
	line: number;
	ownerKey: string | null;
	summary: string;
	outcome: Outcome;
	rule: string | null;
	cost: string | null;
	trail: Decision["trail"];
	priority: number;
}

export interface ChangeItem {
	kind: "missing-design-note" | "review-forced";
	outcome: "blocking";
	path: string | null;
	cost: string;
}

export interface ReviewResult {
	version: string;
	ruleDigest: string;
	gate: GateResult | null;
	designNote: boolean | null;
	ledger: LedgerEntry[] | null;
	changeItems: ChangeItem[];
	findings: ReviewedFinding[];
	/** Unscored Ruff evidence (`--ruff`); never read by the rules or the exit code. */
	ruff: RuffEvidence | null;
	/** `module` when every file's share came from history, else `uniform` (no history evidence). */
	priorityBasis: "commit-share" | "uniform";
	counts: Record<Outcome, number> & { changeBlocking: number };
}

export interface ReviewInputs {
	rules?: readonly Rule[];
	change?: { files: readonly ChangedFile[]; text: string };
	commits?: readonly CommitDiff[];
	moduleLines?: ReadonlyMap<string, number>;
	ruff?: RuffEvidence;
}

const RANK: Record<Outcome, number> = {
	blocking: 0,
	"ask-agent": 1,
	"ask-jev": 2,
	"non-blocking": 3,
	dismiss: 4,
};
const WEIGHT: Record<Outcome, number> = {
	blocking: 3,
	"ask-agent": 1,
	"ask-jev": 1,
	"non-blocking": 1,
	dismiss: 0,
};

function ownerOf(finding: Finding): string | null {
	const key = finding.facts?.ownerKey;
	return typeof key === "string" ? key : null;
}

function share(finding: Finding): number | null {
	const value = finding.facts?.commitShare;
	return typeof value === "number" ? value : null;
}

/** priority = c_p × t_p: severity-weighted unresolved flags in a module times its commit share. */
function prioritise(
	reviewed: Omit<ReviewedFinding, "priority">[],
	findings: readonly Finding[],
): { findings: ReviewedFinding[]; basis: ReviewResult["priorityBasis"] } {
	const weights = new Map<string, number>();
	for (const item of reviewed)
		weights.set(item.path, (weights.get(item.path) ?? 0) + WEIGHT[item.outcome]);
	const shares = new Map<string, number>();
	for (const finding of findings) {
		const value = share(finding);
		if (value !== null) shares.set(finding.path, value);
	}
	const basis = shares.size > 0 ? "commit-share" : "uniform";
	return {
		basis,
		findings: reviewed.map((item) => ({
			...item,
			priority:
				Math.round(
					(weights.get(item.path) ?? 0) *
						(basis === "uniform" ? 1 : (shares.get(item.path) ?? 0)) *
						1000,
				) / 1000,
		})),
	};
}

function changeItems(
	gate: GateResult | null,
	designNote: boolean | null,
	ledger: readonly LedgerEntry[] | null,
): ChangeItem[] {
	const items: ChangeItem[] = [];
	if (gate?.status === "gated" && designNote === false)
		items.push({
			kind: "missing-design-note",
			outcome: "blocking",
			path: null,
			cost: `a gated change (${gate.reasons.join("; ")}) has no "## Design note" in its PR body or commit messages`,
		});
	for (const entry of ledger ?? [])
		if (entry.forced)
			items.push({
				kind: "review-forced",
				outcome: "blocking",
				path: entry.path,
				cost: `${entry.exemptCommits} consecutive exempt commits (${entry.exemptLines} lines, ${Math.round(entry.share * 100)}% of the module) changed ${entry.path} without a full review`,
			});
	return items;
}

/** Pure review of one report (see the module docblock). */
export function reviewReport(report: AuditReport, inputs: ReviewInputs = {}): ReviewResult {
	const rules = inputs.rules ?? DEFAULT_RULES;
	const aposd = report.findings.filter((finding) => finding.kind.startsWith("aposd."));
	const decided = aposd.map((finding) => {
		const decision = decide(finding.kind, finding.facts ?? {}, rules);
		return {
			kind: finding.kind,
			path: finding.path,
			line: finding.range.start.line,
			ownerKey: ownerOf(finding),
			summary: finding.summary,
			outcome: decision.outcome,
			rule: decision.rule,
			cost: decision.cost,
			trail: decision.trail,
		};
	});
	const { findings, basis } = prioritise(decided, aposd);
	findings.sort(
		(a, b) =>
			RANK[a.outcome] - RANK[b.outcome] ||
			b.priority - a.priority ||
			(a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
			a.line - b.line,
	);
	const gate = inputs.change === undefined ? null : classifyChange(inputs.change.files);
	const designNote = inputs.change === undefined ? null : hasDesignNote(inputs.change.text);
	const ledger =
		inputs.commits === undefined
			? null
			: buildLedger(inputs.commits, inputs.moduleLines ?? new Map());
	const items = changeItems(gate, designNote, ledger);
	const counts = { blocking: 0, "ask-agent": 0, "ask-jev": 0, "non-blocking": 0, dismiss: 0 };
	for (const item of findings) counts[item.outcome] += 1;
	return {
		version: REVIEW_VERSION,
		ruleDigest: ruleDigest(rules),
		gate,
		designNote,
		ledger,
		changeItems: items,
		findings,
		ruff: inputs.ruff ?? null,
		priorityBasis: basis,
		counts: { ...counts, changeBlocking: items.length },
	};
}

export interface ReviewRunOptions {
	/** `trellis.yaml` whose `review.rules` replace the bundled table. */
	configPath?: string;
	/** Git ref to diff HEAD against; enables the gate and the ledger. */
	base?: string;
	/** Audited root (defaults to the cwd); used for Git and module sizes. */
	root?: string;
	/** Extra text searched for a design note, e.g. the PR body. */
	bodyPath?: string;
	/** Also run Ruff (naming, annotations, docstrings, commented-out code) as unscored evidence. */
	ruff?: boolean;
}

async function moduleLines(
	root: string,
	commits: readonly CommitDiff[],
): Promise<Map<string, number>> {
	const sizes = new Map<string, number>();
	for (const path of new Set(commits.flatMap((c) => c.files.map((f) => f.path)))) {
		if (!path.endsWith(".py")) continue;
		try {
			const text = await readFile(join(root, path), "utf8");
			sizes.set(
				path,
				text.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#")).length,
			);
		} catch {
			// deleted or renamed away: no current size, never forced on share
		}
	}
	return sizes;
}

/** Load a saved report, then review it (I/O only for the artifact, config, Git and file sizes). */
export async function runReview(
	reportPath: string,
	options: ReviewRunOptions = {},
): Promise<ReviewResult> {
	const report = await loadReportArtifact(reportPath);
	const config =
		options.configPath === undefined ? undefined : await loadAuditConfigFile(options.configPath);
	const rules = config?.review?.rules;
	const root = options.root ?? process.cwd();
	const base = rulesInput(rules);
	if (options.base === undefined) {
		const paths = report.findings.map((finding) => finding.path);
		return reviewReport(report, { ...base, ...(await ruffInput(options, root, paths)) });
	}
	const change = await readChange(root, options.base);
	const body = options.bodyPath === undefined ? "" : await readFile(options.bodyPath, "utf8");
	const commits = await readRecentCommits(root, 200);
	return reviewReport(report, {
		...base,
		change: { files: change.files, text: `${body}\n${change.messages}` },
		commits,
		moduleLines: await moduleLines(root, commits),
		...(await ruffInput(
			options,
			root,
			change.files.map((file) => file.path),
		)),
	});
}

function rulesInput(rules: readonly Rule[] | undefined): ReviewInputs {
	return rules === undefined ? {} : { rules };
}

async function ruffInput(
	options: ReviewRunOptions,
	root: string,
	paths: readonly string[],
): Promise<{ ruff?: RuffEvidence }> {
	if (options.ruff !== true) return {};
	const python = [...new Set(paths.filter((path) => path.endsWith(".py")))];
	return { ruff: await runRuff(root, python) };
}
