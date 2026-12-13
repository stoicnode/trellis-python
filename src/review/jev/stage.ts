/**
 * The Jev stage of `trellis review`: packets for `ask-jev` findings go to a Jev
 * client in size-bounded batches; each answer becomes a verdict with a dead band
 * (neither confident nor sure enough means `uncertain`). Verdicts are advisory
 * evidence attached to the review: they never change an outcome, block, or touch
 * the sloppiness index. The dead-band thresholds are uncalibrated.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReviewedFinding } from "../review.ts";
import type { JevAnswer, JevClient } from "./client.ts";
import {
	buildPackets,
	type JevPacket,
	type PacketOptions,
	type Span,
	withinCap,
} from "./packet.ts";
import { DEFAULT_MAX_DECISION_PACKETS, JEV_MODEL, JEV_RUBRIC_VERSION } from "./questions.ts";

export const JEV_THRESHOLDS = {
	supports: 0.7,
	contradicts: 0.3,
	evidence: 0.5,
	batchChars: 48_000,
} as const;

export type JevVerdictLabel = "supports" | "contradicts" | "uncertain";

export interface JevVerdict {
	packetId: string;
	kind: string;
	path: string;
	line: number;
	verdict: JevVerdictLabel;
	problem: number | null;
	evidence: number | null;
	cached: boolean;
	/** Why no model answer backs this verdict (`uncertain` without asking). */
	reason?: string;
}

export type JevEvidence =
	| {
			state: "complete" | "incomplete";
			model: string;
			rubric: string;
			thresholds: typeof JEV_THRESHOLDS;
			verdicts: JevVerdict[];
			skipped: string[];
			usage: { inputTokens: number; outputTokens: number; cost: number };
			elapsedMs: number;
			/** Triaged packets left unasked by the cap (also listed in `skipped`). */
			notAsked: number;
			reason?: string;
	  }
	| { state: "unavailable"; reason: string }
	| {
			state: "dry-run";
			model: string;
			rubric: string;
			packets: JevPacket[];
			skipped: string[];
			notAsked: number;
	  };

export function verdictOf(answer: JevAnswer): JevVerdictLabel {
	if (answer.evidence < JEV_THRESHOLDS.evidence) return "uncertain";
	if (answer.problem >= JEV_THRESHOLDS.supports) return "supports";
	if (answer.problem <= JEV_THRESHOLDS.contradicts) return "contradicts";
	return "uncertain";
}

export interface JevStageOptions {
	/** Absent means unavailable (no API key); `dryRun` needs no client. */
	client?: JevClient;
	dryRun?: boolean;
	/** Directory of per-packet answers keyed by packet hash; never inside the audited root unless the caller says so. */
	cacheDir?: string;
	/** The code spans that make up a finding's packet (the unit, chain functions, clone members). */
	spansOf?: (finding: ReviewedFinding) => readonly Span[];
	/** Preamble counts, cap and ordering for triaged findings. */
	packets?: PacketOptions;
}

async function readCache(dir: string | undefined, id: string): Promise<JevAnswer | null> {
	if (dir === undefined) return null;
	try {
		const parsed = JSON.parse(
			await readFile(join(dir, `${id}.json`), "utf8"),
		) as Partial<JevAnswer>;
		return typeof parsed.problem === "number" && typeof parsed.evidence === "number"
			? { problem: parsed.problem, evidence: parsed.evidence }
			: null;
	} catch {
		return null;
	}
}

async function writeCache(dir: string | undefined, id: string, answer: JevAnswer): Promise<void> {
	if (dir === undefined) return;
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, `${id}.json`), JSON.stringify(answer));
}

type Usage = { inputTokens: number; outputTokens: number; cost: number };
type Answers = Map<string, { answer: JevAnswer; cached: boolean }>;

/** One request per packet, so a cached answer never depends on what else was asked with it. */
async function askEach(
	pending: readonly JevPacket[],
	options: JevStageOptions,
	answers: Answers,
	skipped: string[],
): Promise<{ model: string; usage: Usage; failure: string | undefined }> {
	const usage: Usage = { inputTokens: 0, outputTokens: 0, cost: 0 };
	let model = JEV_MODEL;
	let failure: string | undefined;
	for (const packet of pending) {
		try {
			const result = await options.client?.ask([packet]);
			if (result === undefined) break;
			model = result.model;
			usage.inputTokens += result.usage.inputTokens;
			usage.outputTokens += result.usage.outputTokens;
			usage.cost += result.usage.cost;
			const answer = result.answers.get(packet.id);
			if (answer === undefined) {
				skipped.push(`${packet.path}:${packet.line} (no usable answer)`);
				continue;
			}
			answers.set(packet.id, { answer, cached: false });
			await writeCache(options.cacheDir, packet.id, answer);
		} catch (error) {
			failure ??= error instanceof Error ? error.message : String(error);
			skipped.push(`${packet.path}:${packet.line} (request failed)`);
		}
	}
	return { model, usage, failure };
}

function verdictFor(packet: JevPacket, answers: Answers): JevVerdict[] {
	const base = { packetId: packet.id, kind: packet.kind, path: packet.path, line: packet.line };
	if (packet.truncated)
		return [
			{
				...base,
				verdict: "uncertain",
				problem: null,
				evidence: null,
				cached: false,
				reason: "the flagged code did not fit the packet; not sent",
			},
		];
	const found = answers.get(packet.id);
	if (found === undefined) return [];
	return [
		{
			...base,
			verdict: verdictOf(found.answer),
			problem: found.answer.problem,
			evidence: found.answer.evidence,
			cached: found.cached,
		},
	];
}

/** Cached answers for the sendable packets; the cap does not count them. */
async function cachedAnswers(
	packets: readonly JevPacket[],
	dir: string | undefined,
): Promise<Answers> {
	const answers: Answers = new Map();
	for (const packet of packets.filter((p) => !p.truncated)) {
		const hit = await readCache(dir, packet.id);
		if (hit !== null) answers.set(packet.id, { answer: hit, cached: true });
	}
	return answers;
}

export async function runJevStage(
	root: string,
	findings: readonly ReviewedFinding[],
	options: JevStageOptions,
): Promise<JevEvidence> {
	const built = await buildPackets(root, findings, options.spansOf ?? (() => []), options.packets);
	const skipped = built.skipped;
	const answers = await cachedAnswers(built.packets, options.cacheDir);
	const max = options.packets?.maxPackets ?? DEFAULT_MAX_DECISION_PACKETS;
	const { asked: packets, overCap } = withinCap(built.packets, new Set(answers.keys()), max);
	for (const packet of overCap)
		skipped.push(
			`${packet.path}:${packet.line} (not asked: over the cap of ${max} decision packets per run)`,
		);
	const notAsked = overCap.length;
	if (options.dryRun === true)
		return {
			state: "dry-run",
			model: JEV_MODEL,
			rubric: JEV_RUBRIC_VERSION,
			packets,
			skipped,
			notAsked,
		};
	if (options.client === undefined)
		return { state: "unavailable", reason: "OPENROUTER_API_KEY is not set" };
	const pending = packets.filter((packet) => !packet.truncated && !answers.has(packet.id));
	const started = performance.now();
	const { model, usage, failure } = await askEach(pending, options, answers, skipped);
	return {
		state: failure === undefined ? "complete" : "incomplete",
		model,
		rubric: JEV_RUBRIC_VERSION,
		thresholds: JEV_THRESHOLDS,
		verdicts: packets.flatMap((packet) => verdictFor(packet, answers)),
		skipped,
		usage,
		elapsedMs: Math.round(performance.now() - started),
		notAsked,
		...(failure === undefined ? {} : { reason: failure }),
	};
}
