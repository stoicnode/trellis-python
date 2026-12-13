/**
 * Deterministic APOSD review of a saved audit report (SPEC §12 `trellis review`):
 * rule decisions with trails, the gate classification of a change, the
 * exemption ledger and a priority ranking. No model and no audit runs here; the
 * result is a separate artifact that never touches the sloppiness index.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import { loadReportArtifact } from "../compare/load.ts";
import type { AuditReport, Finding } from "../contract/index.ts";
import type { ReviewConfig } from "../contract/review-config.ts";
import {
	type ChangedFile,
	classifyChange,
	executableLines,
	type GateResult,
	hasDesignNote,
} from "./gate.ts";
import { readChange, readRecentCommits } from "./git-diff.ts";
import { type HaikuRunOptions, haikuEvidence } from "./haiku/run.ts";
import type { HaikuEvidence } from "./haiku/stage.ts";
import { type JevRunOptions, jevEvidence } from "./jev/run.ts";
import type { JevEvidence } from "./jev/stage.ts";
import { buildLedger, type CommitDiff, type LedgerEntry } from "./ledger.ts";
import { loadReviewConfig } from "./review-config.ts";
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
	/** Set when a blocking decision was lowered because the finding is not part of the change. */
	demoted: "exempt-change" | "outside-change" | null;
	trail: Decision["trail"];
	priority: number;
}

export interface ChangeItem {
	kind: "missing-design-note";
	outcome: "blocking";
	path: string | null;
	cost: string;
}

export interface ReviewResult {
	version: string;
	/** What was reviewed: the report's repo identity and the Git commits the change was read from. */
	inputs: { reportIdentity: string | null; head: string | null; base: string | null };
	warnings: string[];
	ruleDigest: string;
	gate: GateResult | null;
	designNote: boolean | null;
	ledger: LedgerEntry[] | null;
	changeItems: ChangeItem[];
	findings: ReviewedFinding[];
	/** Unscored Ruff evidence (`--ruff`); never read by the rules or the exit code. */
	ruff: RuffEvidence | null;
	/** Advisory Jev verdicts for `ask-jev` findings (`--jev`); never changes an outcome. */
	jev: JevEvidence | null;
	/** Advisory Haiku findings with verified quotes (`--haiku`); never changes an outcome. */
	haiku: HaikuEvidence | null;
	/** `module` when every file's share came from history, else `uniform` (no history evidence). */
	priorityBasis: "commit-share" | "uniform";
	counts: Record<Outcome, number> & { changeBlocking: number };
}

export interface ReviewInputs {
	rules?: readonly Rule[];
	change?: { files: readonly ChangedFile[]; text: string };
	commits?: readonly CommitDiff[];
	moduleLines?: ReadonlyMap<string, number>;
	head?: string;
	baseSha?: string;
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

function changeItems(gate: GateResult | null, designNote: boolean | null): ChangeItem[] {
	const items: ChangeItem[] = [];
	if (gate?.status === "gated" && designNote === false)
		items.push({
			kind: "missing-design-note",
			outcome: "blocking",
			path: null,
			cost: `a gated change (${gate.reasons.join("; ")}) has no "## Design note" in its PR body or commit messages`,
		});
	return items;
}

export class NoAposdAnalysisError extends Error {
	constructor() {
		super(
			"the report has no trellis.aposd analysis; audit with `aposd: {enabled: true}` before reviewing",
		);
		this.name = "NoAposdAnalysisError";
	}
}

/** A forced ledger entry for a touched module removes the exemption: the change is gated. */
function applyLedger(
	gate: GateResult,
	ledger: readonly LedgerEntry[],
): { gate: GateResult; ledger: LedgerEntry[] } {
	const forced = ledger.filter((entry) => entry.forced);
	if (gate.status === "gated" || forced.length === 0) return { gate, ledger: [...ledger] };
	const reasons = forced.map(
		(entry) =>
			`${entry.path} had ${entry.exemptCommits} consecutive exempt commits (${entry.exemptLines} lines, ${Math.round(entry.share * 100)}% of the module), so it needs a full review`,
	);
	return { gate: { ...gate, status: "gated", reasons }, ledger: [...ledger] };
}

/** With a change, blocking applies only to findings in files the gated diff touches. */
function scopeDecision(
	decision: Decision,
	path: string,
	gate: GateResult | null,
	touched: ReadonlySet<string>,
): { decision: Decision; demoted: ReviewedFinding["demoted"] } {
	if (gate === null || decision.outcome !== "blocking") return { decision, demoted: null };
	const demoted =
		gate.status === "exempt" ? "exempt-change" : touched.has(path) ? null : "outside-change";
	return demoted === null
		? { decision, demoted }
		: { decision: { ...decision, outcome: "non-blocking" }, demoted };
}

function warningsOf(report: AuditReport, inputs: ReviewInputs): string[] {
	const warnings: string[] = [];
	const identity = report.repo.identity;
	if (
		inputs.head !== undefined &&
		identity !== undefined &&
		!inputs.head.startsWith(identity) &&
		!identity.startsWith(inputs.head)
	)
		warnings.push(
			`the report was audited at ${identity.slice(0, 12)} but HEAD is ${inputs.head.slice(0, 12)}`,
		);
	return warnings;
}

/** Pure review of one report (see the module docblock). */
export function reviewReport(report: AuditReport, inputs: ReviewInputs = {}): ReviewResult {
	const analyses = "evidence" in report ? report.evidence.analyses : [];
	if (!analyses.some((analysis) => analysis.provider.id === "trellis.aposd"))
		throw new NoAposdAnalysisError();
	const rules = inputs.rules ?? DEFAULT_RULES;
	const aposd = report.findings.filter((finding) => finding.kind.startsWith("aposd."));
	const gate0 = inputs.change === undefined ? null : classifyChange(inputs.change.files);
	const touched = new Set(inputs.change?.files.map((file) => file.path) ?? []);
	const ledger0 =
		inputs.commits === undefined
			? null
			: buildLedger(inputs.commits, inputs.moduleLines ?? new Map()).filter((entry) =>
					touched.has(entry.path),
				);
	const applied =
		gate0 !== null && ledger0 !== null
			? applyLedger(gate0, ledger0)
			: { gate: gate0, ledger: ledger0 };
	const gate = applied.gate;
	const decided = aposd.map((finding) => {
		const raw = decide(finding.kind, finding.facts ?? {}, rules);
		const { decision, demoted } = scopeDecision(raw, finding.path, gate, touched);
		return {
			kind: finding.kind,
			path: finding.path,
			line: finding.range.start.line,
			ownerKey: ownerOf(finding),
			summary: finding.summary,
			outcome: decision.outcome,
			rule: decision.rule,
			cost: decision.cost,
			demoted,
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
	const designNote = inputs.change === undefined ? null : hasDesignNote(inputs.change.text);
	const items = changeItems(gate, designNote);
	const counts = { blocking: 0, "ask-agent": 0, "ask-jev": 0, "non-blocking": 0, dismiss: 0 };
	for (const item of findings) counts[item.outcome] += 1;
	return {
		version: REVIEW_VERSION,
		inputs: {
			reportIdentity: report.repo.identity ?? null,
			head: inputs.head ?? null,
			base: inputs.baseSha ?? null,
		},
		warnings: warningsOf(report, inputs),
		ruleDigest: ruleDigest(rules),
		gate,
		designNote,
		ledger: applied.ledger,
		changeItems: items,
		findings,
		ruff: inputs.ruff ?? null,
		jev: null,
		haiku: null,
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
	/**
	 * Send `ask-jev` packets (source excerpts) to Jev via OpenRouter. Explicit opt-in:
	 * the only network use in `trellis review`. `dryRun` builds the packets and sends nothing.
	 */
	jev?: JevRunOptions;
	/** Send whole Python modules with findings to a flash-tier model via OpenRouter (opt-in network use; OPENROUTER_API_KEY). */
	haiku?: HaikuRunOptions;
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
			sizes.set(path, executableLines(text.split("\n")));
		} catch {
			// deleted or renamed away: no current size, never forced on share
		}
	}
	return sizes;
}

/** A design note in the PR body reviews the commits under review, so it ends their exempt streak too. */
async function withBodyNote(
	root: string,
	base: string,
	body: string,
	commits: CommitDiff[],
): Promise<CommitDiff[]> {
	if (!hasDesignNote(body)) return commits;
	const range = await runGit(root, ["rev-list", `${base}..HEAD`]);
	const inRange = new Set(range.ok ? range.out.split("\n").filter((sha) => sha !== "") : []);
	return commits.map((commit) =>
		inRange.has(commit.sha) ? { ...commit, message: `${commit.message ?? ""}\n${body}` } : commit,
	);
}

async function shaOf(root: string, ref: string): Promise<string | null> {
	const result = await runGit(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
	return result.ok ? result.out.trim() : null;
}

/** Load a saved report, then review it (I/O only for the artifact, config, Git and file sizes). */
export async function runReview(
	reportPath: string,
	options: ReviewRunOptions = {},
): Promise<ReviewResult> {
	const root = options.root ?? process.cwd();
	const config = await loadReviewConfig(root, options.configPath);
	let result = await reviewWithoutJev(reportPath, options, config);
	if (options.jev === undefined && options.haiku === undefined) return result;
	const report = await loadReportArtifact(reportPath);
	if (options.jev !== undefined) {
		const cap = config?.maxDecisionPackets;
		const jev = cap === undefined ? options.jev : { maxDecisionPackets: cap, ...options.jev };
		result = { ...result, jev: await jevEvidence(report, result, root, jev) };
	}
	if (options.haiku !== undefined)
		result = { ...result, haiku: await haikuEvidence(report, result, root, options.haiku) };
	return result;
}

async function reviewWithoutJev(
	reportPath: string,
	options: ReviewRunOptions,
	review: ReviewConfig | undefined,
): Promise<ReviewResult> {
	const report = await loadReportArtifact(reportPath);
	const root = options.root ?? process.cwd();
	const base = review?.rules === undefined ? {} : { rules: review.rules };
	if (options.base === undefined)
		return reviewReport(report, {
			...base,
			...(await ruffInput(
				options,
				root,
				report.findings.map((finding) => finding.path),
			)),
		});
	const change = await readChange(root, options.base);
	const body = options.bodyPath === undefined ? "" : await readFile(options.bodyPath, "utf8");
	const commits = await withBodyNote(root, options.base, body, await readRecentCommits(root, 200));
	const [head, baseSha] = await Promise.all([shaOf(root, "HEAD"), shaOf(root, options.base)]);
	return reviewReport(report, {
		...base,
		...(head === null ? {} : { head }),
		...(baseSha === null ? {} : { baseSha }),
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

async function ruffInput(
	options: ReviewRunOptions,
	root: string,
	paths: readonly string[],
): Promise<{ ruff?: RuffEvidence }> {
	if (options.ruff !== true) return {};
	const python = [
		...new Set(paths.filter((path) => path.endsWith(".py") && existsSync(join(root, path)))),
	];
	return { ruff: await runRuff(root, python) };
}
