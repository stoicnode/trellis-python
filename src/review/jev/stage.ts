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
import { buildPackets, type JevPacket } from "./packet.ts";
import { JEV_MODEL, JEV_RUBRIC_VERSION } from "./questions.ts";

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
	problem: number;
	evidence: number;
	cached: boolean;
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
			reason?: string;
	  }
	| { state: "unavailable"; reason: string }
	| { state: "dry-run"; model: string; rubric: string; packets: JevPacket[]; skipped: string[] };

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
	/** Other files that belong to a finding's packet (clone members). */
	filesOf?: (finding: ReviewedFinding) => readonly string[];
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

function batchesOf(packets: readonly JevPacket[]): JevPacket[][] {
	const out: JevPacket[][] = [];
	let batch: JevPacket[] = [];
	let chars = 0;
	for (const packet of packets) {
		const size = packet.excerpts.reduce((sum, e) => sum + e.text.length, 0);
		if (batch.length > 0 && chars + size > JEV_THRESHOLDS.batchChars) {
			out.push(batch);
			batch = [];
			chars = 0;
		}
		batch.push(packet);
		chars += size;
	}
	if (batch.length > 0) out.push(batch);
	return out;
}

type Usage = { inputTokens: number; outputTokens: number; cost: number };
type Answers = Map<string, { answer: JevAnswer; cached: boolean }>;

async function askAll(
	pending: readonly JevPacket[],
	options: JevStageOptions,
	answers: Answers,
): Promise<{ model: string; usage: Usage; failure: string | undefined }> {
	const usage = { inputTokens: 0, outputTokens: 0, cost: 0 };
	let model = JEV_MODEL;
	for (const batch of batchesOf(pending)) {
		try {
			const result = await options.client?.ask(batch);
			if (result === undefined) break;
			model = result.model;
			usage.inputTokens += result.usage.inputTokens;
			usage.outputTokens += result.usage.outputTokens;
			usage.cost += result.usage.cost;
			for (const [id, answer] of result.answers) {
				answers.set(id, { answer, cached: false });
				await writeCache(options.cacheDir, id, answer);
			}
		} catch (error) {
			return { model, usage, failure: error instanceof Error ? error.message : String(error) };
		}
	}
	return { model, usage, failure: undefined };
}

export async function runJevStage(
	root: string,
	findings: readonly ReviewedFinding[],
	options: JevStageOptions,
): Promise<JevEvidence> {
	const { packets, skipped } = await buildPackets(root, findings, options.filesOf ?? (() => []));
	if (options.dryRun === true)
		return { state: "dry-run", model: JEV_MODEL, rubric: JEV_RUBRIC_VERSION, packets, skipped };
	if (options.client === undefined)
		return { state: "unavailable", reason: "OPENROUTER_API_KEY is not set" };
	const answers: Answers = new Map();
	const pending: JevPacket[] = [];
	for (const packet of packets) {
		const hit = await readCache(options.cacheDir, packet.id);
		if (hit === null) pending.push(packet);
		else answers.set(packet.id, { answer: hit, cached: true });
	}
	const { model, usage, failure } = await askAll(pending, options, answers);
	const verdicts = packets.flatMap((packet): JevVerdict[] => {
		const found = answers.get(packet.id);
		if (found === undefined) return [];
		return [
			{
				packetId: packet.id,
				kind: packet.kind,
				path: packet.path,
				line: packet.line,
				verdict: verdictOf(found.answer),
				problem: found.answer.problem,
				evidence: found.answer.evidence,
				cached: found.cached,
			},
		];
	});
	return {
		state: failure === undefined ? "complete" : "incomplete",
		model,
		rubric: JEV_RUBRIC_VERSION,
		thresholds: JEV_THRESHOLDS,
		verdicts,
		skipped,
		usage,
		...(failure === undefined ? {} : { reason: failure }),
	};
}
