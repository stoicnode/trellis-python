import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
	CLI_CALL_TIMEOUT_MS,
	CLI_ENV_ALLOWLIST,
	classify,
	claudeArgs,
	cliBackoffMs,
	cliEnv,
	createSpawnClaude,
	type ProcessResult,
	parseEnvelope,
	readOutcome,
	type SpawnFn,
	spawnClaude,
} from "./claude-cli.ts";

const ok = (extra: Record<string, unknown> = {}): ProcessResult => ({
	status: 0,
	stderr: "",
	stdout: JSON.stringify({ result: "hi", usage: { input_tokens: 1, output_tokens: 2 }, ...extra }),
});
const failed = (stdout: string, status = 1): ProcessResult => ({ status, stdout, stderr: "" });
const errorEnvelope = (api_error_status: number | null, result = "x"): ProcessResult =>
	failed(JSON.stringify({ result, is_error: true, api_error_status }));

describe("claude argv", () => {
	test("is the exact isolated invocation, with the system prompt last and nothing persisted", () => {
		expect(claudeArgs("haiku", "SYS")).toEqual([
			"-p",
			"--output-format",
			"json",
			"--model",
			"haiku",
			"--tools",
			"",
			"--strict-mcp-config",
			"--disable-slash-commands",
			"--safe-mode",
			"--no-session-persistence",
			"--setting-sources",
			"",
			"--system-prompt",
			"SYS",
		]);
	});
});

describe("claude environment", () => {
	test("passes only the allow-list and never an Anthropic or OpenRouter variable", () => {
		const env = cliEnv({
			PATH: "/bin",
			HOME: "/h",
			USER: "u1",
			LOGNAME: "u1",
			HTTPS_PROXY: "http://p",
			NO_PROXY: "x",
			NODE_EXTRA_CA_CERTS: "/ca",
			SSL_CERT_FILE: "/ssl",
			CLAUDE_CONFIG_DIR: "/cfg",
			ANTHROPIC_API_KEY: "sk-ant",
			ANTHROPIC_AUTH_TOKEN: "t",
			ANTHROPIC_BASE_URL: "u",
			OPENROUTER_API_KEY: "sk-or",
			AWS_SECRET_ACCESS_KEY: "s",
			LANG: undefined,
		});
		expect(env).toEqual({
			PATH: "/bin",
			HOME: "/h",
			USER: "u1",
			LOGNAME: "u1",
			HTTPS_PROXY: "http://p",
			NO_PROXY: "x",
			NODE_EXTRA_CA_CERTS: "/ca",
			SSL_CERT_FILE: "/ssl",
			CLAUDE_CONFIG_DIR: "/cfg",
		});
		expect(CLI_ENV_ALLOWLIST.some((n) => /ANTHROPIC|OPENROUTER/.test(n))).toBe(false);
	});
});

describe("spawnClaude", () => {
	test("spawns claude with the argv, the filtered env, the prompt on stdin and an empty cwd that is removed", () => {
		const seen: { cwd: string; existed: boolean }[] = [];
		let captured: Parameters<SpawnFn> | undefined;
		const spawn: SpawnFn = (...args) => {
			captured = args;
			seen.push({ cwd: args[2].cwd, existed: existsSync(args[2].cwd) });
			return { status: 0, stdout: "out", stderr: null };
		};
		const run = createSpawnClaude({
			spawn,
			env: { PATH: "/bin", ANTHROPIC_API_KEY: "sk-ant", OPENROUTER_API_KEY: "sk-or" },
		});
		const result = run({ model: "haiku", system: "SYS", input: "BODY" });
		expect(result).toEqual({ status: 0, stdout: "out", stderr: "" });
		expect(captured?.[0]).toBe("claude");
		expect(captured?.[1]).toEqual(claudeArgs("haiku", "SYS"));
		expect(captured?.[2]).toMatchObject({
			env: { PATH: "/bin" },
			input: "BODY",
			timeout: CLI_CALL_TIMEOUT_MS,
			encoding: "utf8",
		});
		expect(seen[0]?.existed).toBe(true);
		expect(existsSync(seen[0]?.cwd ?? "")).toBe(false);
		expect(JSON.stringify(captured?.[2].env)).not.toMatch(/sk-/);
	});

	test("reports the spawn error code and honours a timeout override", () => {
		let timeout = 0;
		const run = createSpawnClaude({
			timeoutMs: 5,
			spawn: (_c, _a, options) => {
				timeout = options.timeout;
				return {
					status: null,
					error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
				};
			},
		});
		expect(run({ model: "m", system: "s", input: "i" })).toEqual({
			status: null,
			stdout: "",
			stderr: "",
			error: "ETIMEDOUT",
		});
		expect(timeout).toBe(5);
	});

	test("the default runner exists and fails closed without spawning when the binary is absent", () => {
		const saved = process.env.PATH;
		process.env.PATH = "/nonexistent-trellis-path";
		try {
			expect(spawnClaude({ model: "m", system: "s", input: "i" }).error).toBe("ENOENT");
		} finally {
			process.env.PATH = saved;
		}
	});
});

describe("claude envelope and classification", () => {
	test("reads text, resolved models, tokens, cost and the structured error fields", () => {
		expect(
			parseEnvelope(
				JSON.stringify({
					result: "r",
					is_error: true,
					api_error_status: 401,
					total_cost_usd: 0.5,
					usage: { input_tokens: 1, cache_read_input_tokens: 2, output_tokens: 3 },
					modelUsage: { b: {}, a: {} },
				}),
			),
		).toEqual({
			text: "r",
			model: "a,b",
			usage: { inputTokens: 3, outputTokens: 3 },
			cost: 0.5,
			isError: true,
			apiErrorStatus: 401,
		});
		expect(parseEnvelope("not json")).toBeUndefined();
		expect(parseEnvelope(JSON.stringify({ result: 1 }))).toBeUndefined();
		expect(parseEnvelope("{}")).toMatchObject({ text: "", cost: undefined, isError: false });
	});

	test("classifies by the structured fields, never by digits in the output", () => {
		expect(classify({ status: null, stdout: "", stderr: "", error: "ENOENT" })).toMatchObject({
			errorClass: "missing-binary",
			fatal: true,
		});
		expect(classify({ status: null, stdout: "", stderr: "", error: "ETIMEDOUT" })).toEqual({
			errorClass: "timeout",
			retry: true,
			fatal: false,
		});
		const cls = (r: ProcessResult) => {
			const outcome = readOutcome(r);
			return "failure" in outcome ? outcome.failure : undefined;
		};
		expect(cls(errorEnvelope(401))).toMatchObject({ errorClass: "auth", fatal: true });
		expect(cls(errorEnvelope(403))).toMatchObject({ errorClass: "auth", fatal: true });
		expect(cls(errorEnvelope(null, "Not logged in. Please run /login"))).toMatchObject({
			errorClass: "auth",
			fatal: true,
		});
		expect(cls(errorEnvelope(429))).toMatchObject({ errorClass: "usage-limit", fatal: true });
		expect(cls(errorEnvelope(529))).toMatchObject({ errorClass: "overloaded", retry: true });
		expect(cls(errorEnvelope(503))).toMatchObject({ errorClass: "overloaded", fatal: false });
		expect(cls(errorEnvelope(400))).toMatchObject({ errorClass: "http-400", retry: true });
		expect(cls(errorEnvelope(null, "boom"))).toMatchObject({ errorClass: "api-error" });
		// Digits that look like statuses, in a non-error envelope and in stderr, are inert.
		expect(
			cls({
				status: 1,
				stdout: '{"result":"401 429 unauthorized rate limit"}',
				stderr: "401 oauth",
			}),
		).toMatchObject({ errorClass: "exit-1", fatal: false });
		expect(cls({ status: null, stdout: "", stderr: "" })).toMatchObject({
			errorClass: "exit-none",
		});
		expect(cls({ status: 0, stdout: "plain text", stderr: "" })).toMatchObject({
			errorClass: "bad-envelope",
		});
	});

	test("returns the envelope for a clean run and backs off by doubling", () => {
		expect(readOutcome(ok())).toMatchObject({ envelope: { text: "hi" } });
		expect(cliBackoffMs(1)).toBe(1000);
		expect(cliBackoffMs(3)).toBe(4000);
	});
});
