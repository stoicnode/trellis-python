/**
 * Jev Decisions API client (OpenRouter alpha endpoint). The only network call in
 * `trellis review`, made only when the caller opts in. `fetch` is injectable so
 * tests exercise the real request/response handling against a local server.
 */
import { z } from "zod";
import type { JevPacket } from "./packet.ts";
import { JEV_ENDPOINT, JEV_MODEL, jevQuestionsFor } from "./questions.ts";

export interface JevAnswer {
	/** P(true) of the problem question. */
	problem: number;
	/** P(true) that the excerpt is sufficient. */
	evidence: number;
}

export interface JevBatchResult {
	model: string;
	answers: Map<string, JevAnswer>;
	usage: { inputTokens: number; outputTokens: number; cost: number };
}

export interface JevClient {
	ask(packets: readonly JevPacket[]): Promise<JevBatchResult>;
}

const noul = z.object({ noul: z.number().min(0).max(1) });
const responseSchema = z.object({
	model: z.string(),
	answers: z.record(z.string(), z.unknown()),
	usage: z.object({
		input_tokens: z.number(),
		output_tokens: z.number(),
		cost: z.number().default(0),
	}),
});

function requestBody(packets: readonly JevPacket[]): unknown {
	const questions: Record<string, unknown> = {};
	for (const packet of packets) {
		const set = jevQuestionsFor(packet.kind);
		if (set === null) continue;
		const lead = `For the record with id ${JSON.stringify(packet.id)}: `;
		questions[`${packet.id}__problem`] = {
			...set.problem,
			instructions: lead + set.problem.instructions,
		};
		questions[`${packet.id}__evidence`] = {
			...set.evidence,
			instructions: lead + set.evidence.instructions,
		};
	}
	return {
		model: JEV_MODEL,
		state: {
			description: "Python design-review packets: finding summary plus source excerpts",
			records: packets.map((packet) => packet.record),
		},
		questions,
	};
}

export class JevError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "JevError";
	}
}

export interface HttpJevOptions {
	apiKey: string;
	endpoint?: string;
	fetch?: typeof fetch;
	retries?: number;
	/** Per-request limit in milliseconds (default 60,000). */
	timeoutMs?: number;
}

export function createHttpJevClient(options: HttpJevOptions): JevClient {
	const doFetch = options.fetch ?? fetch;
	const retries = options.retries ?? 3;
	return {
		async ask(packets) {
			for (let attempt = 0; ; attempt += 1) {
				const response = await doFetch(options.endpoint ?? JEV_ENDPOINT, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${options.apiKey}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(requestBody(packets)),
					signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
				});
				if (response.ok) return parse(packets, await response.json());
				const retryable = response.status === 429 || response.status === 529;
				if (!retryable || attempt >= retries)
					throw new JevError(`Jev request failed: HTTP ${response.status}`);
				await Bun.sleep(250 * 2 ** attempt);
			}
		},
	};
}

function parse(packets: readonly JevPacket[], json: unknown): JevBatchResult {
	const parsed = responseSchema.safeParse(json);
	if (!parsed.success) throw new JevError("Jev response was not the expected shape");
	const answers = new Map<string, JevAnswer>();
	for (const packet of packets) {
		const problem = noul.safeParse(parsed.data.answers[`${packet.id}__problem`]);
		const evidence = noul.safeParse(parsed.data.answers[`${packet.id}__evidence`]);
		// A refused or missing answer leaves this packet out; the stage lists it as skipped.
		if (problem.success && evidence.success)
			answers.set(packet.id, { problem: problem.data.noul, evidence: evidence.data.noul });
	}
	const usage = parsed.data.usage;
	return {
		model: parsed.data.model,
		answers,
		usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cost: usage.cost },
	};
}
