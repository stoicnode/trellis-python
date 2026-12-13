/** Wires the Haiku stage into a review: client from the environment, the plan from the findings. */
import type { AuditReport } from "../../contract/index.ts";
import { resolveCacheDir } from "../cache-dir.ts";
import { findingKey, reportFindingKey } from "../finding-key.ts";
import type { ReviewResult } from "../review.ts";
import { isTestPath } from "../test-path.ts";
import { CLAUDE_CLI_MODEL, createClaudeCliHaikuClient } from "./cli-client.ts";
import { createHttpHaikuClient, type HaikuClient } from "./client.ts";
import { HAIKU_LIMITS } from "./prompt.ts";
import { type HaikuEvidence, type HaikuPair, type HaikuProvider, runHaikuStage } from "./stage.ts";
import { unflaggedModules } from "./unflagged.ts";

export interface HaikuRunOptions {
	dryRun?: boolean;
	client?: HaikuClient;
	allowDataCollection?: boolean;
	/** Also sweep the largest modules that have no finding (sends more source; opt-in). */
	unflagged?: boolean;
	/** `openrouter` (default, needs OPENROUTER_API_KEY) or `claude-cli` (the user's Claude Code login). */
	provider?: HaikuProvider;
	/** Directory caching finished, verified results by request hash. */
	cacheDir?: string;
	/** claude-cli only: milliseconds after which no more requests are sent (default 20 minutes). */
	timeBudgetMs?: number;
}

/** Stage-level limit for claude-cli runs (each call is a subscription-metered process). */
export const CLAUDE_CLI_TIME_BUDGET_MS = 20 * 60_000;

/** The client for the provider: the injected one, else from the environment (null: unavailable). */
export function clientFor(options: HaikuRunOptions): HaikuClient | undefined {
	if (options.client !== undefined) return options.client;
	if (options.provider === "claude-cli")
		return createClaudeCliHaikuClient({ model: CLAUDE_CLI_MODEL });
	const apiKey = process.env.OPENROUTER_API_KEY;
	return apiKey === undefined || apiKey === ""
		? undefined
		: createHttpHaikuClient({ apiKey, allowDataCollection: options.allowDataCollection === true });
}

/**
 * Pair requests for the `ask-agent` co-change findings (the leakage evidence), and a sweep of
 * the modules that have other non-dismissed findings, in review order (most urgent first).
 */
export function haikuPlan(
	report: AuditReport,
	result: ReviewResult,
): { pairs: HaikuPair[]; sweep: string[] } {
	const facts = new Map(report.findings.map((f) => [reportFindingKey(f), f.facts ?? {}]));
	const pairs: HaikuPair[] = [];
	const seenPairs = new Set<string>();
	const sweep = new Set<string>();
	for (const finding of result.findings) {
		if (finding.outcome === "dismiss" || isTestPath(finding.path)) continue;
		const f = facts.get(findingKey(finding)) ?? {};
		const other = f.other;
		if (finding.kind === "aposd.co-change-without-import" && typeof other === "string") {
			const pairKey = [finding.path, other].sort().join("\0");
			if (!isTestPath(other) && !seenPairs.has(pairKey)) {
				seenPairs.add(pairKey);
				pairs.push({
					a: finding.path,
					b: other,
					sharedCommits: Number(f.sharedCommits) || 0,
					degreePercent: Math.round((Number(f.couplingDegree) || 0) * 100),
				});
			}
			continue;
		}
		sweep.add(finding.path);
	}
	return { pairs, sweep: [...sweep] };
}

export async function haikuEvidence(
	report: AuditReport,
	result: ReviewResult,
	root: string,
	options: HaikuRunOptions,
): Promise<HaikuEvidence> {
	const client = clientFor(options);
	const cacheDir =
		options.cacheDir === undefined
			? undefined
			: await resolveCacheDir(options.cacheDir, "--haiku-cache");
	const plan = haikuPlan(report, result);
	const unflagged = options.unflagged
		? await unflaggedModules(
				root,
				new Set([
					...result.findings.map((f) => f.path),
					...plan.pairs.flatMap((pair) => [pair.a, pair.b]),
				]),
				HAIKU_LIMITS.maxUnflagged,
			)
		: [];
	return runHaikuStage(
		root,
		{ ...plan, unflagged },
		{
			...(client === undefined ? {} : { client }),
			...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
			...(cacheDir === undefined ? {} : { cacheDir }),
			...(options.provider === undefined ? {} : { provider: options.provider }),
			...(options.provider === "claude-cli"
				? {
						model: CLAUDE_CLI_MODEL,
						timeBudgetMs: options.timeBudgetMs ?? CLAUDE_CLI_TIME_BUDGET_MS,
					}
				: {}),
		},
	);
}
