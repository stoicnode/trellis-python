/** Wires the Jev stage into a review: client from the environment, clone members as extra files. */
import type { AuditReport } from "../../contract/index.ts";
import type { ReviewResult } from "../review.ts";
import { createHttpJevClient, type JevClient } from "./client.ts";
import { type JevEvidence, runJevStage } from "./stage.ts";

export interface JevRunOptions {
	dryRun?: boolean;
	cacheDir?: string;
	client?: JevClient;
}

export function jevEvidence(
	report: AuditReport,
	result: ReviewResult,
	root: string,
	options: JevRunOptions,
): Promise<JevEvidence> {
	const files = new Map(
		report.findings.map((finding) => [
			`${finding.kind}|${finding.path}|${finding.range.start.line}`,
			finding.facts?.files,
		]),
	);
	const apiKey = process.env.OPENROUTER_API_KEY;
	const client =
		options.client ??
		(apiKey === undefined || apiKey === "" ? undefined : createHttpJevClient({ apiKey }));
	return runJevStage(root, result.findings, {
		...(client === undefined ? {} : { client }),
		...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
		...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
		filesOf: (finding) => {
			const list = files.get(`${finding.kind}|${finding.path}|${finding.line}`);
			return Array.isArray(list)
				? list.filter((item): item is string => typeof item === "string")
				: [];
		},
	});
}
