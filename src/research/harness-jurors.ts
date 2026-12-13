/**
 * Juror adapters for the model harness (research only). `jev` is the real packet builder, HTTP
 * client and verdict rule, with no cache so every run is uncached. `claude-cli` runs one item per
 * `claude -p` call on the Claude Code login, through the shared runner of src/review/claude-cli.ts
 * (no tools, no MCP, safe mode, no session persisted, empty directory, allow-listed environment). Network and process access are injectable; keys never print.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
	type Classified,
	cliBackoffMs,
	type ProcessRunner,
	readOutcome,
	retryable,
	spawnClaude,
} from "../review/claude-cli.ts";
import { createHttpJevClient, type JevClient } from "../review/jev/client.ts";
import type { JevPacket } from "../review/jev/packet.ts";
import { JEV_MODEL, JEV_RUBRIC_VERSION, jevQuestionsFor } from "../review/jev/questions.ts";
import { verdictOf } from "../review/jev/stage.ts";
import { AskFailure, type Juror, type Reply, type Usage, type Verdict } from "./model-harness.ts";

export interface Prices {
	/** USD per million tokens; assumed upper bounds when the endpoint reports no cost. */
	input: number;
	output: number;
}

/** Assumed ceilings, not quotes: the Decisions endpoint is alpha and its price is not published. */
export const DEFAULT_PRICES: Prices = { input: 1, output: 4 };
const CHARS_PER_TOKEN = 3;
const JEV_OUTPUT_TOKENS = 300;
const FIXED_PROMPT_CHARS = 1_800;
/** Most requests one Jev ask may send: the first plus two retries. */
const JEV_RETRIES = 2;
const CLI_RETRIES = 2;

const noUsage: Usage = { inputTokens: 0, outputTokens: 0, cost: 0 };

function packetChars(packet: JevPacket): number {
	const set = jevQuestionsFor(packet.kind, packet.preamble, packet.partial, packet.subject);
	const questions = set === null ? 0 : JSON.stringify(set).length;
	return packet.record.excerpts.reduce((sum, e) => sum + e.text.length, 0) + questions;
}

/** Worst-case USD of one Jev request for `packet`: a token upper bound at the assumed prices. */
export function jevWorstCaseUsd(packet: JevPacket, prices: Prices): number {
	if (packet.truncated) return 0;
	const input = Math.ceil((packetChars(packet) + FIXED_PROMPT_CHARS) / CHARS_PER_TOKEN);
	return (input * prices.input + JEV_OUTPUT_TOKENS * prices.output) / 1_000_000;
}

export interface JevJurorOptions {
	apiKey: string;
	fetch?: typeof fetch;
	client?: JevClient;
	prices?: Prices;
}

/** The error class of a Jev failure: the HTTP status when there is one, never the message. */
export function jevErrorClass(error: unknown): string {
	if (error instanceof DOMException || (error instanceof Error && error.name === "TimeoutError"))
		return "timeout";
	const message = error instanceof Error ? error.message : "";
	const status = /HTTP (\d{3})/.exec(message)?.[1];
	if (status !== undefined) return `http-${status}`;
	return message.includes("expected shape") ? "bad-response" : "request-error";
}

export function jevJuror(options: JevJurorOptions): Juror {
	const base = options.fetch ?? fetch;
	let sent = 0;
	const counted = ((...args: Parameters<typeof fetch>) => {
		sent += 1;
		return base(...args);
	}) as typeof fetch;
	const client =
		options.client ??
		createHttpJevClient({ apiKey: options.apiKey, fetch: counted, retries: JEV_RETRIES });
	const prices = options.prices ?? DEFAULT_PRICES;
	return {
		name: "jev",
		model: JEV_MODEL,
		rubric: JEV_RUBRIC_VERSION,
		worstCaseUsd: (packet) => jevWorstCaseUsd(packet, prices),
		estimateUsd: (usage) =>
			(usage.inputTokens * prices.input + usage.outputTokens * prices.output) / 1_000_000,
		async ask(packet) {
			// The stage never sends a packet whose unit did not fit; it answers uncertain.
			if (packet.truncated) return { verdict: "uncertain", usage: noUsage, truncated: true };
			sent = 0;
			const result = await client.ask([packet]).catch((error: unknown) => {
				throw new AskFailure(jevErrorClass(error), Math.max(1, sent));
			});
			const answer = result.answers.get(packet.id);
			if (answer === undefined) throw new AskFailure("no-answer", Math.max(1, sent));
			return {
				verdict: verdictOf(answer),
				problem: answer.problem,
				evidence: answer.evidence,
				usage: result.usage,
				reportedModel: result.model,
				attempts: Math.max(1, sent),
			};
		},
	};
}

const CLI_SYSTEM = [
	"You are one juror judging a code-design question about one Python unit.",
	"Answer supports if the answer to the question is clearly yes for the code shown,",
	"contradicts if clearly no, uncertain if you cannot tell from the excerpt.",
	"Judge on the code only. Many units are fine code: do not say supports by default.",
	'Reply with only a JSON object: {"verdict": "supports"} or {"verdict": "contradicts"} or {"verdict": "uncertain"}.',
].join(" ");

const SAMPLE_COUNTS = {
	"aposd.shallow-module": { I: 1, thin: 1, P: 1, delegating: 1 },
	"aposd.exception-density": {
		H: 1,
		handlerFunctions: 1,
		default: 1,
		silentBroad: 1,
		broadSuppress: 1,
		translation: 1,
		targets: 1,
		raiseSites: 1,
	},
} as const;

/** Names the CLI rubric by the system prompt and every question text it can send. */
function cliRubric(): string {
	const questions = Object.entries(SAMPLE_COUNTS).map(([kind, counts]) => [
		jevQuestionsFor(kind, null, null),
		jevQuestionsFor(kind, counts, { shown: 1, total: 2, unit: "units" }),
	]);
	const hash = createHash("sha256")
		.update(JSON.stringify([CLI_SYSTEM, questions]))
		.digest("hex")
		.slice(0, 12);
	return `trellis-harness-cli-v1:${hash}`;
}

export const CLI_RUBRIC = cliRubric();

/** The rubric a record of `juror` must have been made under. */
export const rubricOf = (juror: string): string =>
	juror === "jev" ? JEV_RUBRIC_VERSION : CLI_RUBRIC;

/** The question and the masked code, as one prompt body. */
export function cliPrompt(packet: JevPacket): string {
	const set = jevQuestionsFor(packet.kind, packet.preamble, packet.partial, packet.subject);
	if (set === null) throw new Error(`no question for ${packet.kind}`);
	const { instructions, criteria } = set.problem;
	return [
		`Question: ${instructions}`,
		`yes means: ${criteria.true}`,
		`no means: ${criteria.false}`,
		...packet.record.excerpts.flatMap((e) => [`--- ${e.file}`, e.text]),
	].join("\n");
}

/** The verdict in the reply, tolerating a code fence; undefined when none can be read. */
export function parseVerdict(stdout: string): Verdict | undefined {
	const start = stdout.indexOf("{");
	const end = stdout.lastIndexOf("}");
	if (start < 0 || end <= start) return undefined;
	try {
		const value: unknown = JSON.parse(stdout.slice(start, end + 1));
		const parsed = z
			.looseObject({ verdict: z.enum(["supports", "contradicts", "uncertain"]) })
			.safeParse(value);
		return parsed.success ? parsed.data.verdict : undefined;
	} catch {
		return undefined;
	}
}

export interface CliJurorOptions {
	model?: string;
	run?: ProcessRunner;
	/** Backoff between retries; tests pass a no-op. */
	sleep?: (ms: number) => Promise<void>;
}

export function claudeCliJuror(options: CliJurorOptions = {}): Juror {
	const model = options.model ?? "haiku";
	const run = options.run ?? spawnClaude;
	const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
	const attempt = (input: string): { reply?: Reply; failure?: Classified } => {
		const outcome = readOutcome(run({ model, system: CLI_SYSTEM, input }));
		if ("failure" in outcome) return outcome;
		const { envelope } = outcome;
		const verdict = parseVerdict(envelope.text);
		if (verdict === undefined) return { failure: retryable("no-verdict") };
		return {
			reply: {
				verdict,
				usage: { ...envelope.usage, cost: envelope.cost ?? 0 },
				...(envelope.model === undefined ? {} : { reportedModel: envelope.model }),
			},
		};
	};
	return {
		name: "claude-cli",
		model,
		rubric: CLI_RUBRIC,
		worstCaseUsd: () => 0,
		async ask(packet) {
			if (packet.truncated) return { verdict: "uncertain", usage: noUsage, truncated: true };
			const input = cliPrompt(packet);
			let last: Classified = { errorClass: "unknown", retry: false, fatal: false };
			for (let tries = 1; tries <= CLI_RETRIES + 1; tries += 1) {
				const { reply, failure } = attempt(input);
				if (reply !== undefined) return { ...reply, attempts: tries };
				last = failure ?? last;
				if (last.fatal || !last.retry || tries > CLI_RETRIES)
					throw new AskFailure(last.errorClass, tries);
				await sleep(cliBackoffMs(tries));
			}
			throw new AskFailure(last.errorClass, CLI_RETRIES + 1);
		},
	};
}

// The runner lives in src/review so the review does not import from research; these keep the
// research import paths working.
export {
	CLI_ENV_ALLOWLIST,
	cliEnv,
	type ProcessResult,
	type ProcessRunner,
	parseEnvelope,
	spawnClaude,
} from "../review/claude-cli.ts";
