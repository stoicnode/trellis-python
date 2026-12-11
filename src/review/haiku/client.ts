/** Anthropic Messages API client for the Haiku stage. `fetch` is injectable for tests. */
import { z } from "zod";
import { HAIKU_CATEGORIES } from "./categories.ts";
import { HAIKU_LIMITS, HAIKU_MODEL, RESPONSE_SCHEMA } from "./prompt.ts";

export interface HaikuRawFinding {
	category: (typeof HAIKU_CATEGORIES)[number];
	file: string;
	quote: string;
	explanation: string;
}

export interface HaikuRequest {
	system: string;
	/** Cached first (the files), then the instruction that varies between requests. */
	files: string;
	instruction: string;
}

export interface HaikuReply {
	findings: HaikuRawFinding[];
	usage: { inputTokens: number; outputTokens: number };
	/** Set when the model gave no usable answer (refusal, cut off): the module is skipped, not failed. */
	skipped?: string;
}

export interface HaikuClient {
	ask(request: HaikuRequest): Promise<HaikuReply>;
}

export class HaikuError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "HaikuError";
	}
}

const answerSchema = z.object({
	findings: z.array(
		z.object({
			category: z.enum(HAIKU_CATEGORIES),
			file: z.string(),
			quote: z.string().min(1),
			explanation: z.string().min(1),
		}),
	),
});

const messageSchema = z.object({
	stop_reason: z.string().nullable().optional(),
	content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
	usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
});

export interface HttpHaikuOptions {
	apiKey: string;
	endpoint?: string;
	fetch?: typeof fetch;
	retries?: number;
	timeoutMs?: number;
}

function parseReply(json: unknown): HaikuReply {
	const message = messageSchema.safeParse(json);
	if (!message.success) throw new HaikuError("Anthropic response was not the expected shape");
	const usage = {
		inputTokens: message.data.usage.input_tokens,
		outputTokens: message.data.usage.output_tokens,
	};
	const stop = message.data.stop_reason;
	if (stop === "refusal") return { findings: [], usage, skipped: "the model declined (refusal)" };
	if (stop === "max_tokens")
		return { findings: [], usage, skipped: "the answer was cut off (max_tokens)" };
	const text = message.data.content.find((part) => part.type === "text")?.text ?? "";
	try {
		return { findings: answerSchema.parse(JSON.parse(text)).findings, usage };
	} catch {
		throw new HaikuError("Haiku did not return the requested JSON");
	}
}

function requestBody(request: HaikuRequest): unknown {
	return {
		model: HAIKU_MODEL,
		max_tokens: HAIKU_LIMITS.maxOutputTokens,
		system: request.system,
		output_config: {
			effort: "low",
			format: { type: "json_schema", schema: RESPONSE_SCHEMA },
		},
		messages: [
			{
				role: "user",
				content: [
					{ type: "text", text: request.files, cache_control: { type: "ephemeral" } },
					{ type: "text", text: request.instruction },
				],
			},
		],
	};
}

function retryDelay(response: Response, attempt: number): number {
	const header = Number(response.headers.get("retry-after"));
	return Number.isFinite(header) && header > 0 ? Math.min(header, 30) * 1000 : 250 * 2 ** attempt;
}

export function createHttpHaikuClient(options: HttpHaikuOptions): HaikuClient {
	const doFetch = options.fetch ?? fetch;
	const retries = options.retries ?? 2;
	return {
		async ask(request) {
			for (let attempt = 0; ; attempt += 1) {
				const response = await doFetch(
					options.endpoint ?? "https://api.anthropic.com/v1/messages",
					{
						method: "POST",
						headers: {
							"x-api-key": options.apiKey,
							"anthropic-version": "2023-06-01",
							"content-type": "application/json",
						},
						body: JSON.stringify(requestBody(request)),
						signal: AbortSignal.timeout(options.timeoutMs ?? HAIKU_LIMITS.timeoutMs),
					},
				);
				if (response.ok) return parseReply(await response.json());
				const retryable = [429, 529].includes(response.status) || response.status >= 500;
				if (!retryable || attempt >= retries)
					throw new HaikuError(`Anthropic request failed: HTTP ${response.status}`);
				await Bun.sleep(retryDelay(response, attempt));
			}
		},
	};
}
