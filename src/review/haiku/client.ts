/** Anthropic Messages API client for the Haiku stage. `fetch` is injectable for tests. */
import { z } from "zod";
import {
	HAIKU_LIMITS,
	HAIKU_MODEL,
	type HaikuRawFinding,
	responseSchema,
	SYSTEM_PROMPT,
} from "./prompt.ts";

export interface HaikuReply {
	findings: HaikuRawFinding[];
	usage: { inputTokens: number; outputTokens: number };
}

export interface HaikuClient {
	ask(userPrompt: string): Promise<HaikuReply>;
}

export class HaikuError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "HaikuError";
	}
}

const messageSchema = z.object({
	content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
	usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
});

export interface HttpHaikuOptions {
	apiKey: string;
	endpoint?: string;
	fetch?: typeof fetch;
	retries?: number;
}

function parseReply(json: unknown): HaikuReply {
	const message = messageSchema.safeParse(json);
	if (!message.success) throw new HaikuError("Anthropic response was not the expected shape");
	const text = message.data.content.find((part) => part.type === "text")?.text ?? "";
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	let findings: z.infer<typeof responseSchema>;
	try {
		findings = responseSchema.parse(JSON.parse(text.slice(start, end + 1)));
	} catch {
		throw new HaikuError("Haiku did not return the requested JSON");
	}
	return {
		findings: findings.findings,
		usage: {
			inputTokens: message.data.usage.input_tokens,
			outputTokens: message.data.usage.output_tokens,
		},
	};
}

export function createHttpHaikuClient(options: HttpHaikuOptions): HaikuClient {
	const doFetch = options.fetch ?? fetch;
	const retries = options.retries ?? 2;
	return {
		async ask(userPrompt) {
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
						body: JSON.stringify({
							model: HAIKU_MODEL,
							max_tokens: HAIKU_LIMITS.maxOutputTokens,
							temperature: 0,
							system: SYSTEM_PROMPT,
							messages: [{ role: "user", content: userPrompt }],
						}),
					},
				);
				if (response.ok) return parseReply(await response.json());
				const retryable =
					response.status === 429 || response.status === 529 || response.status >= 500;
				if (!retryable || attempt >= retries)
					throw new HaikuError(`Anthropic request failed: HTTP ${response.status}`);
				await Bun.sleep(250 * 2 ** attempt);
			}
		},
	};
}
