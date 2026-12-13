/** Wires the Jev stage into a review: client from the environment, clone members as extra files. */
import type { AuditReport, Finding } from "../../contract/index.ts";
import { resolveCacheDir } from "../cache-dir.ts";
import { findingKey, reportFindingKey } from "../finding-key.ts";
import type { ReviewResult } from "../review.ts";
import { createHttpJevClient, type JevClient } from "./client.ts";
import type { Span } from "./packet.ts";
import { type JevEvidence, runJevStage } from "./stage.ts";
import {
	isRecord,
	partialShown,
	passThroughParameter,
	preambleCounts,
	triagePriority,
	triageSpans,
} from "./triage-facts.ts";

export interface JevRunOptions {
	dryRun?: boolean;
	cacheDir?: string;
	client?: JevClient;
	allowDataCollection?: boolean;
	/** Most packets asked per run; overflow is listed as not asked (default 12). */
	maxDecisionPackets?: number;
	/** State computed counts in the question of triaged kinds (default true). */
	preamble?: boolean;
}

/** The code the finding is about: clone members at their lines, chain functions, else the finding's own span. */
function spansFrom(finding: Finding): Span[] {
	const facts = finding.facts ?? {};
	const list = (
		value: unknown,
		path: (item: Record<string, unknown>) => unknown,
		from: string,
		to: string,
	) =>
		(Array.isArray(value) ? value : []).flatMap((item): Span[] => {
			if (!isRecord(item)) return [];
			const p = path(item);
			const start = item[from];
			const end = item[to];
			return typeof p === "string" && typeof start === "number" && typeof end === "number"
				? [{ path: p, from: start, to: end }]
				: [];
		});
	const triaged = triageSpans(finding);
	if (triaged.length > 0) return triaged;
	const clones = list(facts.members, (m) => m.path, "startLine", "endLine");
	if (finding.kind === "aposd.clone-co-change" && clones.length > 0) return clones;
	const chain = list(facts.chain, () => finding.path, "line", "endLine");
	if (finding.kind === "aposd.pass-through-variable" && chain.length > 0) return chain;
	return [{ path: finding.path, from: finding.range.start.line, to: finding.range.end.line }];
}

export async function jevEvidence(
	report: AuditReport,
	result: ReviewResult,
	root: string,
	options: JevRunOptions,
): Promise<JevEvidence> {
	const spans = new Map(
		report.findings.map((finding) => [reportFindingKey(finding), spansFrom(finding)]),
	);
	const byKey = new Map(report.findings.map((finding) => [reportFindingKey(finding), finding]));
	const lookup = (finding: Parameters<typeof findingKey>[0]) => byKey.get(findingKey(finding));
	const apiKey = process.env.OPENROUTER_API_KEY;
	const client =
		options.client ??
		(apiKey === undefined || apiKey === ""
			? undefined
			: createHttpJevClient({ apiKey, allowDataCollection: options.allowDataCollection === true }));
	const cacheDir =
		options.cacheDir === undefined
			? undefined
			: await resolveCacheDir(options.cacheDir, "--jev-cache");
	return runJevStage(root, result.findings, {
		...(client === undefined ? {} : { client }),
		...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
		...(cacheDir === undefined ? {} : { cacheDir }),
		spansOf: (finding) => spans.get(findingKey(finding)) ?? [],
		packets: {
			...(options.maxDecisionPackets === undefined
				? {}
				: { maxPackets: options.maxDecisionPackets }),
			priorityOf: (finding) => {
				const source = lookup(finding);
				return source === undefined ? 0 : triagePriority(source);
			},
			subjectOf: (finding) => {
				const source = lookup(finding);
				return source === undefined ? null : passThroughParameter(source);
			},
			partialOf: (finding) => {
				const source = lookup(finding);
				return source === undefined ? null : partialShown(source);
			},
			...(options.preamble === false
				? {}
				: {
						preambleOf: (finding) => {
							const source = lookup(finding);
							return source === undefined ? null : preambleCounts(source);
						},
					}),
		},
	});
}
