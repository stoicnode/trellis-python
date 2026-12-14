/**
 * Shared runner for the Claude Code CLI (`claude -p`), used by the review's Haiku stage and the
 * research harness. What the call is configured to do: no tools, no MCP servers, no slash
 * commands, `--safe-mode` (CLAUDE.md, skills, plugins, hooks, custom agents disabled),
 * `--setting-sources ""`, `--no-session-persistence` (no transcript written to
 * `~/.claude/projects`), an empty temporary working directory, the prompt on stdin, and an
 * environment allow-list with no `ANTHROPIC_*` or `OPENROUTER_*` variable. What it does NOT
 * guarantee: the system prompt replaces the default one but Claude Code still adds its SDK
 * identity and an environment block; HOME and CLAUDE_CONFIG_DIR are inherited, so the login
 * credentials (and anything the CLI reads from there) are in reach; admin-managed (policy)
 * settings still apply and may route the call elsewhere; the source still leaves the machine for
 * Anthropic. Cost depends on the login: a Console/API-billed login is billed. The process
 * boundary ({@link ProcessRunner}, {@link SpawnFn}) is injectable so tests never spawn the binary.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export interface CliUsage {
	inputTokens: number;
	outputTokens: number;
}

export interface ProcessResult {
	status: number | null;
	stdout: string;
	stderr: string;
	/** The spawn error code (ENOENT, ETIMEDOUT) when the process could not run to completion. */
	error?: string;
}

/** The process boundary: tests stub this; the default spawns the real CLI. */
export type ProcessRunner = (call: {
	model: string;
	system: string;
	input: string;
}) => ProcessResult;

/**
 * The environment variables the child may see: no API credential. The proxy and certificate
 * variables let a corporate network work; CLAUDE_CONFIG_DIR keeps a relocated login findable. USER and LOGNAME are needed on macOS, where the CLI reads its login from the Keychain by account name (without them it reports "Not logged in").
 */
export const CLI_ENV_ALLOWLIST = [
	"PATH",
	"HOME",
	"LANG",
	"TERM",
	"TMPDIR",
	"USER",
	"LOGNAME",
	"HTTPS_PROXY",
	"HTTP_PROXY",
	"NO_PROXY",
	"https_proxy",
	"http_proxy",
	"no_proxy",
	"NODE_EXTRA_CA_CERTS",
	"SSL_CERT_FILE",
	"CLAUDE_CONFIG_DIR",
] as const;

export function cliEnv(
	source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const name of CLI_ENV_ALLOWLIST) {
		const value = source[name];
		if (value !== undefined) env[name] = value;
	}
	return env;
}

/** The exact argv of one call (the prompt itself goes on stdin, the system prompt after the flag). */
export function claudeArgs(model: string, system: string): string[] {
	return [
		"-p",
		"--output-format",
		"json",
		"--model",
		model,
		"--tools",
		"",
		"--strict-mcp-config",
		"--disable-slash-commands",
		"--safe-mode",
		"--no-session-persistence",
		"--setting-sources",
		"",
		"--system-prompt",
		system,
	];
}

/** Per-call limit: one request, then the child is killed (surfaces as the `timeout` class). */
export const CLI_CALL_TIMEOUT_MS = 300_000;
const MAX_BUFFER = 16 * 1024 * 1024;

export interface SpawnOutput {
	status: number | null;
	stdout?: string | null;
	stderr?: string | null;
	error?: Error;
}

export type SpawnFn = (
	command: string,
	args: string[],
	options: {
		cwd: string;
		env: Record<string, string>;
		input: string;
		encoding: "utf8";
		timeout: number;
		maxBuffer: number;
	},
) => SpawnOutput;

export interface SpawnClaudeOptions {
	spawn?: SpawnFn;
	/** The environment to filter; defaults to the process environment. */
	env?: Readonly<Record<string, string | undefined>>;
	timeoutMs?: number;
	/** Parent of the empty per-call working directory (removed afterwards); default the OS temp. */
	tempRoot?: string;
}

/** A runner over `spawn` (default: the real `claude`) with the isolation of {@link claudeArgs}. */
export function createSpawnClaude(options: SpawnClaudeOptions = {}): ProcessRunner {
	const spawn = options.spawn ?? (spawnSync as unknown as SpawnFn);
	return ({ model, system, input }) => {
		const cwd = mkdtempSync(join(options.tempRoot ?? tmpdir(), "trellis-claude-cli-"));
		try {
			const result = spawn("claude", claudeArgs(model, system), {
				cwd,
				env: cliEnv(options.env ?? process.env),
				input,
				encoding: "utf8",
				timeout: options.timeoutMs ?? CLI_CALL_TIMEOUT_MS,
				maxBuffer: MAX_BUFFER,
			});
			const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
			return {
				status: result.status,
				stdout: result.stdout ?? "",
				stderr: result.stderr ?? "",
				...(code === undefined ? {} : { error: code }),
			};
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	};
}

export const spawnClaude: ProcessRunner = (call) => createSpawnClaude()(call);

const envelopeSchema = z.looseObject({
	result: z.string().default(""),
	is_error: z.boolean().optional(),
	api_error_status: z.number().nullable().optional(),
	total_cost_usd: z.number().nonnegative().optional(),
	usage: z
		.looseObject({
			input_tokens: z.number().default(0),
			output_tokens: z.number().default(0),
			cache_creation_input_tokens: z.number().default(0),
			cache_read_input_tokens: z.number().default(0),
		})
		.optional(),
	modelUsage: z.record(z.string(), z.unknown()).optional(),
});

export interface Envelope {
	text: string;
	/** The model id(s) the CLI reports it ran (the alias resolved), comma-joined; undefined if none. */
	model: string | undefined;
	usage: CliUsage;
	/** The USD the CLI reports (`total_cost_usd`); undefined when it reports none. */
	cost: number | undefined;
	isError: boolean;
	/** The HTTP status of the API error, from the envelope's structured field. */
	apiErrorStatus: number | undefined;
}

/** The `--output-format json` envelope: reply text, reported model(s), token usage and cost. */
export function parseEnvelope(stdout: string): Envelope | undefined {
	try {
		const parsed = envelopeSchema.safeParse(JSON.parse(stdout));
		if (!parsed.success) return undefined;
		const u = parsed.data.usage;
		const models = Object.keys(parsed.data.modelUsage ?? {}).sort();
		return {
			text: parsed.data.result,
			model: models.length === 0 ? undefined : models.join(","),
			isError: parsed.data.is_error === true,
			apiErrorStatus: parsed.data.api_error_status ?? undefined,
			cost: parsed.data.total_cost_usd,
			usage: {
				inputTokens:
					(u?.input_tokens ?? 0) +
					(u?.cache_creation_input_tokens ?? 0) +
					(u?.cache_read_input_tokens ?? 0),
				outputTokens: u?.output_tokens ?? 0,
			},
		};
	} catch {
		return undefined;
	}
}

export interface Classified {
	errorClass: string;
	retry: boolean;
	/** True when no other request can work either (missing binary, login, usage limit). */
	fatal: boolean;
}

export const retryable = (errorClass: string): Classified => ({
	errorClass,
	retry: true,
	fatal: false,
});

/** The envelope's own words for a logged-out CLI (it reports no HTTP status then). */
const LOGGED_OUT = /not logged in|please run \/login|invalid api key/i;

/** The class of an `is_error` envelope, from its structured status; fatal ones end the stage. */
function classifyEnvelope(envelope: Envelope): Classified {
	const status = envelope.apiErrorStatus;
	if (status === undefined)
		return LOGGED_OUT.test(envelope.text)
			? { errorClass: "auth", retry: false, fatal: true }
			: retryable("api-error");
	if (status === 401 || status === 403) return { errorClass: "auth", retry: false, fatal: true };
	if (status === 429) return { errorClass: "usage-limit", retry: false, fatal: true };
	return retryable(status === 529 || status >= 500 ? "overloaded" : `http-${status}`);
}

/**
 * The class of a failed run from the spawn error, the exit status and the envelope's structured
 * fields (`is_error`, `api_error_status`). Digits in the output (a token count) never count; the
 * reply text is read only for the CLI's logged-out message, and only on an `is_error` envelope.
 */
export function classify(result: ProcessResult, envelope?: Envelope): Classified {
	if (result.error === "ENOENT") return { errorClass: "missing-binary", retry: false, fatal: true };
	if (result.error === "ETIMEDOUT") return retryable("timeout");
	if (envelope?.isError === true) return classifyEnvelope(envelope);
	return retryable(`exit-${result.status ?? "none"}`);
}

export type Outcome = { envelope: Envelope } | { failure: Classified };

/** One run's result as an envelope, or the classified failure (a bad exit, an error envelope). */
export function readOutcome(result: ProcessResult): Outcome {
	const envelope = result.error === undefined ? parseEnvelope(result.stdout) : undefined;
	if (envelope?.isError === true) return { failure: classify(result, envelope) };
	if (result.status !== 0 || result.error !== undefined) return { failure: classify(result) };
	if (envelope === undefined) return { failure: retryable("bad-envelope") };
	return { envelope };
}

/** Wait between retries: one second, doubling. */
export const cliBackoffMs = (tries: number): number => 1_000 * 2 ** (tries - 1);
