/** Wires the Haiku stage into a review: client from the environment, the plan from the findings. */
import type { AuditReport } from "../../contract/index.ts";
import { findingKey, reportFindingKey } from "../finding-key.ts";
import type { ReviewResult } from "../review.ts";
import { createHttpHaikuClient, type HaikuClient } from "./client.ts";
import { type HaikuEvidence, type HaikuPair, runHaikuStage } from "./stage.ts";
import { isTestPath } from "./test-path.ts";

export interface HaikuRunOptions {
	dryRun?: boolean;
	client?: HaikuClient;
	allowDataCollection?: boolean;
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

export function haikuEvidence(
	report: AuditReport,
	result: ReviewResult,
	root: string,
	options: HaikuRunOptions,
): Promise<HaikuEvidence> {
	const apiKey = process.env.OPENROUTER_API_KEY;
	const client =
		options.client ??
		(apiKey === undefined || apiKey === ""
			? undefined
			: createHttpHaikuClient({
					apiKey,
					allowDataCollection: options.allowDataCollection === true,
				}));
	return runHaikuStage(root, haikuPlan(report, result), {
		...(client === undefined ? {} : { client }),
		...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
	});
}
