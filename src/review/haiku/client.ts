/** OpenRouter chat-completions client for the flash-tier review stage. `fetch` is injectable for tests. */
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
	usage: { inputTokens: number; outputTokens: number; cost?: number };
	/** The model id the provider reports it ran (an alias resolved), when it reports one. */
	model?: string;
	/** Set when the model gave no usable answer (refusal, cut off): the module is skipped, not failed. */
	skipped?: string;
}

export interface HaikuClient {
	ask(request: HaikuRequest): Promise<HaikuReply>;
}

export class HaikuError extends Error {
	/** True when retrying any other request cannot work either (missing binary, not logged in). */
	readonly fatal: boolean;
	constructor(message: string, fatal = false) {
		super(message);
		this.name = "HaikuError";
		this.fatal = fatal;
	}
}

export const answerSchema = z.object({
	findings: z.array(
		z.object({
			category: z.enum(HAIKU_CATEGORIES),
			file: z.string(),
			quote: z.string().min(1),
			explanation: z.string().min(1),
		}),
	),
});

const completionSchema = z.object({
	choices: z
		.array(
			z.object({
				finish_reason: z.string().nullable().optional(),
				message: z.object({
					content: z.string().nullable().optional(),
					refusal: z.string().nullable().optional(),
				}),
			}),
		)
		.min(1),
	usage: z.object({
		prompt_tokens: z.number(),
		completion_tokens: z.number(),
		cost: z.number().optional(),
	}),
});

export interface HttpHaikuOptions {
	apiKey: string;
	endpoint?: string;
	fetch?: typeof fetch;
	retries?: number;
	timeoutMs?: number;
	/** Let OpenRouter use providers that retain or train on prompts (default: deny them). */
	allowDataCollection?: boolean;
}

function parseReply(json: unknown): HaikuReply {
	const completion = completionSchema.safeParse(json);
	if (!completion.success) throw new HaikuError("OpenRouter response was not the expected shape");
	const usage = {
		inputTokens: completion.data.usage.prompt_tokens,
		outputTokens: completion.data.usage.completion_tokens,
		...(completion.data.usage.cost === undefined ? {} : { cost: completion.data.usage.cost }),
	};
	const choice = completion.data.choices[0];
	if (choice === undefined) throw new HaikuError("OpenRouter response had no choice");
	const stop = choice.finish_reason;
	if (choice.message.refusal)
		return { findings: [], usage, skipped: "the model declined (refusal)" };
	if (stop === "content_filter")
		return { findings: [], usage, skipped: "the answer was filtered (content_filter)" };
	if (stop === "length")
		return { findings: [], usage, skipped: "the answer was cut off (max_tokens)" };
	try {
		return {
			findings: answerSchema.parse(JSON.parse(choice.message.content ?? "")).findings,
			usage,
		};
	} catch {
		throw new HaikuError("The model did not return the requested JSON");
	}
}

function requestBody(request: HaikuRequest, allowDataCollection: boolean): unknown {
	return {
		model: HAIKU_MODEL,
		max_tokens: HAIKU_LIMITS.maxOutputTokens,
		temperature: 0,
		// Live check: without this GLM 5.3 Flash spent 7,452 of 8,000 tokens reasoning and was cut off.
		reasoning: { effort: "low" },
		// Route only to providers that honor every parameter below; by default never to one that retains or trains on prompts.
		provider: { require_parameters: true, data_collection: allowDataCollection ? "allow" : "deny" },
		response_format: {
			type: "json_schema",
			json_schema: { name: "trellis_review", strict: true, schema: RESPONSE_SCHEMA },
		},
		messages: [
			{ role: "system", content: request.system },
			{ role: "user", content: `${request.files}\n\n${request.instruction}` },
		],
	};
}

async function failureMessage(response: Response): Promise<string> {
	const body: unknown = await response.json().catch(() => undefined);
	const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(body);
	return `OpenRouter request failed: HTTP ${response.status}${message.success ? ` (${message.data.error.message.slice(0, 200)})` : ""}`;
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
					options.endpoint ?? "https://openrouter.ai/api/v1/chat/completions",
					{
						method: "POST",
						headers: {
							authorization: `Bearer ${options.apiKey}`,
							"content-type": "application/json",
						},
						body: JSON.stringify(requestBody(request, options.allowDataCollection === true)),
						signal: AbortSignal.timeout(options.timeoutMs ?? HAIKU_LIMITS.timeoutMs),
					},
				);
				if (response.ok) return parseReply(await response.json());
				const retryable = [429, 529].includes(response.status) || response.status >= 500;
				if (!retryable || attempt >= retries) throw new HaikuError(await failureMessage(response));
				await Bun.sleep(retryDelay(response, attempt));
			}
		},
	};
}
