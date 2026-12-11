/** Wires the Haiku stage into a review: client from the environment, files chosen from the findings. */
import type { ReviewResult } from "../review.ts";
import { createHttpHaikuClient, type HaikuClient } from "./client.ts";
import { type HaikuEvidence, runHaikuStage } from "./stage.ts";
import { isTestPath } from "./test-path.ts";

export interface HaikuRunOptions {
	dryRun?: boolean;
	client?: HaikuClient;
}

/** Modules to review: the non-dismissed findings' files in review order (most urgent first), tests excluded. */
export function haikuPaths(result: ReviewResult): string[] {
	return [
		...new Set(
			result.findings
				.filter((f) => f.outcome !== "dismiss" && !isTestPath(f.path))
				.map((f) => f.path),
		),
	];
}

export function haikuEvidence(
	result: ReviewResult,
	root: string,
	options: HaikuRunOptions,
): Promise<HaikuEvidence> {
	const apiKey = process.env.ANTHROPIC_API_KEY;
	const client =
		options.client ??
		(apiKey === undefined || apiKey === "" ? undefined : createHttpHaikuClient({ apiKey }));
	return runHaikuStage(root, haikuPaths(result), {
		...(client === undefined ? {} : { client }),
		...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
	});
}
