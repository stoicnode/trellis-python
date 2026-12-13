/**
 * The `claude-cli` provider of the Haiku stage: each request is one `claude -p --model haiku` call
 * on the user's own Claude Code login, with the isolation of {@link spawnClaude} (see its header
 * for what is and is not guaranteed). Cost is the envelope's `total_cost_usd` when it reports one
 * (a Console/API-billed login is billed; the stage's spend cap applies), else unreported so the
 * stage estimates it. No API key is read. A failure is described by its class only, never by the
 * CLI's output. A missing binary, a login failure or a usage limit is fatal for the whole stage;
 * other failures retry with backoff. The process runner and sleep are injectable.
 */
import {
	type Classified,
	cliBackoffMs,
	type ProcessRunner,
	readOutcome,
	spawnClaude,
} from "../claude-cli.ts";
import { answerSchema, type HaikuClient, HaikuError, type HaikuReply } from "./client.ts";
import { RESPONSE_SCHEMA } from "./prompt.ts";

export const CLAUDE_CLI_MODEL = "haiku";
const RETRIES = 2;

const JSON_ONLY = `Reply with only one JSON object and nothing else (no code fence, no commentary) that matches this JSON Schema: ${JSON.stringify(RESPONSE_SCHEMA)}`;

export interface ClaudeCliHaikuOptions {
	model?: string;
	run?: ProcessRunner;
	/** Backoff between retries; tests pass a no-op. */
	sleep?: (ms: number) => Promise<void>;
	retries?: number;
}

/** The answer object in the reply text, tolerating a code fence; undefined when none can be read. */
function parseAnswer(text: string): HaikuReply["findings"] | undefined {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return undefined;
	try {
		const parsed = answerSchema.safeParse(JSON.parse(text.slice(start, end + 1)));
		return parsed.success ? parsed.data.findings : undefined;
	} catch {
		return undefined;
	}
}

type Attempt = { reply: HaikuReply } | { failure: Classified };

function attempt(run: ProcessRunner, model: string, system: string, input: string): Attempt {
	const outcome = readOutcome(run({ model, system, input }));
	if ("failure" in outcome) return outcome;
	const { envelope } = outcome;
	const findings = parseAnswer(envelope.text);
	if (findings === undefined)
		return { failure: { errorClass: "no-json", retry: true, fatal: false } };
	return {
		reply: {
			findings,
			usage: { ...envelope.usage, ...(envelope.cost === undefined ? {} : { cost: envelope.cost }) },
			...(envelope.model === undefined ? {} : { model: envelope.model }),
		},
	};
}

export function createClaudeCliHaikuClient(options: ClaudeCliHaikuOptions = {}): HaikuClient {
	const model = options.model ?? CLAUDE_CLI_MODEL;
	const run = options.run ?? spawnClaude;
	const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
	const retries = options.retries ?? RETRIES;
	return {
		async ask(request) {
			const system = `${request.system}\n\n${JSON_ONLY}`;
			const input = `${request.files}\n\n${request.instruction}`;
			let last: Classified = { errorClass: "unknown", retry: false, fatal: false };
			for (let tries = 1; tries <= retries + 1; tries += 1) {
				const outcome = attempt(run, model, system, input);
				if ("reply" in outcome) return outcome.reply;
				last = outcome.failure;
				if (last.fatal) throw new HaikuError(`claude CLI is not usable (${last.errorClass})`, true);
				if (!last.retry || tries > retries) break;
				await sleep(cliBackoffMs(tries));
			}
			throw new HaikuError(`claude CLI request failed (${last.errorClass})`);
		},
	};
}
