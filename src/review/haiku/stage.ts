/**
 * The Haiku stage of `trellis review`: one packet per Python file (never above the
 * input-token cap), four judgment categories, every finding carrying a quote that
 * must be found verbatim in the source. Quotes that are not found trigger a bounded
 * refill; whatever stays unverified is dropped and counted. Advisory evidence only:
 * it never changes an outcome, blocks, or touches the sloppiness index.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { HaikuClient } from "./client.ts";
import {
	HAIKU_LIMITS,
	HAIKU_MODEL,
	HAIKU_RUBRIC_VERSION,
	refillPrompt,
	userPrompt,
} from "./prompt.ts";
import { type HaikuFinding, verify } from "./verify.ts";

export type HaikuEvidence =
	| {
			state: "complete" | "incomplete";
			model: string;
			rubric: string;
			files: number;
			findings: HaikuFinding[];
			unverifiedDropped: number;
			skipped: string[];
			usage: { inputTokens: number; outputTokens: number };
			reason?: string;
	  }
	| { state: "unavailable"; reason: string }
	| {
			state: "dry-run";
			model: string;
			rubric: string;
			packets: { path: string; estimatedTokens: number }[];
			skipped: string[];
	  };

export interface HaikuStageOptions {
	client?: HaikuClient;
	dryRun?: boolean;
}

export const estimateTokens = (text: string): number =>
	Math.ceil(text.length / HAIKU_LIMITS.charsPerToken);

interface Packet {
	path: string;
	source: string;
}

async function load(root: string, paths: readonly string[]) {
	const packets: Packet[] = [];
	const skipped: string[] = [];
	for (const path of [...new Set(paths)]) {
		const full = resolve(root, path);
		const rel = relative(root, full);
		if (!path.endsWith(".py") || isAbsolute(path) || rel.startsWith("..") || rel === "") {
			skipped.push(`${path} (not a root-relative .py file)`);
			continue;
		}
		if (packets.length >= HAIKU_LIMITS.maxFiles) {
			skipped.push(`${path} (over the ${HAIKU_LIMITS.maxFiles}-file limit)`);
			continue;
		}
		let source: string;
		try {
			source = await readFile(full, "utf8");
		} catch {
			skipped.push(`${path} (unreadable)`);
			continue;
		}
		const tokens = estimateTokens(source);
		if (tokens > HAIKU_LIMITS.maxInputTokens)
			skipped.push(`${path} (about ${tokens} tokens, over the 60k cap)`);
		else packets.push({ path, source });
	}
	return { packets, skipped };
}

async function reviewFile(client: HaikuClient, packet: Packet) {
	const usage = { inputTokens: 0, outputTokens: 0 };
	const found: HaikuFinding[] = [];
	let reply = await client.ask(userPrompt(packet.path, packet.source));
	let bad: ReturnType<typeof verify>["rejected"] = [];
	for (let round = 0; ; round += 1) {
		usage.inputTokens += reply.usage.inputTokens;
		usage.outputTokens += reply.usage.outputTokens;
		const checked = verify(packet.path, packet.source, reply.findings);
		found.push(...checked.verified);
		bad = checked.rejected;
		if (bad.length === 0 || round >= HAIKU_LIMITS.maxRefills) break;
		reply = await client.ask(refillPrompt(packet.path, packet.source, bad));
	}
	return { found, dropped: bad.length, usage };
}

export async function runHaikuStage(
	root: string,
	paths: readonly string[],
	options: HaikuStageOptions,
): Promise<HaikuEvidence> {
	const { packets, skipped } = await load(root, paths);
	if (options.dryRun === true)
		return {
			state: "dry-run",
			model: HAIKU_MODEL,
			rubric: HAIKU_RUBRIC_VERSION,
			packets: packets.map((p) => ({ path: p.path, estimatedTokens: estimateTokens(p.source) })),
			skipped,
		};
	if (options.client === undefined)
		return { state: "unavailable", reason: "ANTHROPIC_API_KEY is not set" };
	const findings: HaikuFinding[] = [];
	const usage = { inputTokens: 0, outputTokens: 0 };
	let dropped = 0;
	let failure: string | undefined;
	let files = 0;
	for (const packet of packets) {
		try {
			const result = await reviewFile(options.client, packet);
			findings.push(...result.found);
			dropped += result.dropped;
			usage.inputTokens += result.usage.inputTokens;
			usage.outputTokens += result.usage.outputTokens;
			files += 1;
		} catch (error) {
			failure = `${packet.path}: ${error instanceof Error ? error.message : String(error)}`;
			break;
		}
	}
	return {
		state: failure === undefined ? "complete" : "incomplete",
		model: HAIKU_MODEL,
		rubric: HAIKU_RUBRIC_VERSION,
		files,
		findings,
		unverifiedDropped: dropped,
		skipped,
		usage,
		...(failure === undefined ? {} : { reason: failure }),
	};
}
