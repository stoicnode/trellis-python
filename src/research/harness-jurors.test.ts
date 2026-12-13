import { describe, expect, test } from "bun:test";
import { item, packet } from "./harness.fixtures.ts";
import {
	CLI_ENV_ALLOWLIST,
	CLI_RUBRIC,
	claudeCliJuror,
	cliEnv,
	cliPrompt,
	DEFAULT_PRICES,
	jevErrorClass,
	jevJuror,
	jevWorstCaseUsd,
	type ProcessResult,
	parseEnvelope,
	parseVerdict,
	rubricOf,
	spawnClaude,
} from "./harness-jurors.ts";
import { AskFailure, runHarness } from "./model-harness.ts";

const target = item("x", "needs-model", "yes");
const asked = target.packets.on;

const envelope = (text: string, extra: Record<string, unknown> = {}): string =>
	JSON.stringify({
		type: "result",
		is_error: false,
		result: text,
		usage: { input_tokens: 120, output_tokens: 8, cache_read_input_tokens: 30 },
		modelUsage: { "claude-haiku-4-5": { inputTokens: 120 } },
		...extra,
	});

const ok = (stdout: string): ProcessResult => ({ status: 0, stdout, stderr: "" });

describe("jevJuror", () => {
	const answerFor = (id: string) =>
		Response.json({
			model: "liquid/d1.3-ultra",
			answers: { [`${id}__problem`]: { noul: 0.9 }, [`${id}__evidence`]: { noul: 0.8 } },
			usage: { input_tokens: 100, output_tokens: 5, cost: 0.002 },
		});

	test("posts one masked packet and turns the answer into a verdict", async () => {
		const bodies: string[] = [];
		const fake = (async (_url: unknown, init?: RequestInit) => {
			bodies.push(String(init?.body));
			return answerFor(asked.id);
		}) as unknown as typeof fetch;
		const juror = jevJuror({ apiKey: "test-key", fetch: fake });
		const answer = await juror.ask(asked, 1);
		expect(answer.verdict).toBe("supports");
		expect(answer.problem).toBe(0.9);
		expect(answer.usage.cost).toBe(0.002);
		expect(answer.reportedModel).toBe("liquid/d1.3-ultra");
		expect(answer.attempts).toBe(1);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).not.toContain("test-key");
		expect(bodies[0]).toContain("file-1");
	});

	test("answers a truncated packet uncertain without a request, marked truncated", async () => {
		const fake = (() => {
			throw new Error("network touched");
		}) as unknown as typeof fetch;
		const answer = await jevJuror({ apiKey: "k", fetch: fake }).ask(packet("t", true), 1);
		expect(answer.verdict).toBe("uncertain");
		expect(answer.truncated).toBe(true);
	});

	test("counts every retry as a request and gives the failure its HTTP class", async () => {
		let calls = 0;
		const fake = (async () => {
			calls += 1;
			return new Response("{}", { status: 503 });
		}) as unknown as typeof fetch;
		const juror = jevJuror({ apiKey: "k", fetch: fake });
		const failure = await juror.ask(asked, 1).catch((e: unknown) => e);
		expect(failure).toBeInstanceOf(AskFailure);
		expect((failure as AskFailure).errorClass).toBe("http-503");
		expect((failure as AskFailure).attempts).toBe(calls);
		expect(calls).toBeLessThanOrEqual(3);
		expect(calls).toBeGreaterThan(1);
	});

	test("classes a rejected key as http-401 and never keeps the message", async () => {
		const fake = (async () =>
			Response.json(
				{ error: { message: "bad key sk-secret" } },
				{ status: 401 },
			)) as unknown as typeof fetch;
		const record = await runHarness([target], jevJuror({ apiKey: "sk-secret", fetch: fake }), {
			arm: "force-all",
			preamble: "on",
			runs: 1,
			maxUsd: 5,
			pairs: [],
		});
		expect(record.failures).toEqual([{ item: "x", run: 1, error: "http-401" }]);
		expect(JSON.stringify(record)).not.toContain("sk-secret");
	});

	test("lets the cap bite on responses that report no cost", async () => {
		const fake = (async () =>
			Response.json({
				model: "m",
				answers: {
					[`${asked.id}__problem`]: { noul: 0.9 },
					[`${asked.id}__evidence`]: { noul: 0.8 },
				},
				usage: { input_tokens: 400_000, output_tokens: 100_000 },
			})) as unknown as typeof fetch;
		const record = await runHarness(
			[target],
			jevJuror({ apiKey: "k", fetch: fake, prices: { input: 1, output: 4 } }),
			{ arm: "force-all", preamble: "on", runs: 5, maxUsd: 1, pairs: [] },
		);
		// 0.4 + 0.4 USD per answer by tokens: two fit under the cap, the third would not.
		expect(record.answers).toHaveLength(2);
		expect(record.spend.usd).toBeCloseTo(1.6);
		expect(record.spend.skippedByCap).toBe(3);
	});

	test("reports a missing answer as no-answer", async () => {
		const fake = (async () =>
			Response.json({
				model: "m",
				answers: {},
				usage: { input_tokens: 1, output_tokens: 1 },
			})) as unknown as typeof fetch;
		const failure = await jevJuror({ apiKey: "k", fetch: fake })
			.ask(asked, 1)
			.catch((e: unknown) => e);
		expect((failure as AskFailure).errorClass).toBe("no-answer");
	});

	test("bounds the worst case by tokens at the assumed prices", () => {
		const usd = jevWorstCaseUsd(asked, DEFAULT_PRICES);
		expect(usd).toBeGreaterThan(0);
		expect(usd).toBeLessThan(0.01);
		expect(jevWorstCaseUsd(asked, { input: 2, output: 8 })).toBeCloseTo(usd * 2, 10);
		expect(jevWorstCaseUsd(packet("t", true), DEFAULT_PRICES)).toBe(0);
	});

	test("names error classes", () => {
		expect(jevErrorClass(new Error("Decisions request failed: HTTP 429 (x)"))).toBe("http-429");
		expect(jevErrorClass(new Error("Jev response was not the expected shape"))).toBe(
			"bad-response",
		);
		expect(jevErrorClass(new DOMException("t", "TimeoutError"))).toBe("timeout");
		expect(jevErrorClass("x")).toBe("request-error");
	});
});

describe("claudeCliJuror", () => {
	const noSleep = async (): Promise<void> => {};

	test("sends the question and masked code, reads the verdict, model and usage", async () => {
		const calls: { model: string; system: string; input: string }[] = [];
		const juror = claudeCliJuror({
			sleep: noSleep,
			run: (call) => {
				calls.push(call);
				return ok(envelope('```json\n{"verdict": "contradicts"}\n```'));
			},
		});
		const answer = await juror.ask(asked, 1);
		expect(answer.verdict).toBe("contradicts");
		expect(answer.usage).toEqual({ inputTokens: 150, outputTokens: 8, cost: 0 });
		expect(answer.reportedModel).toBe("claude-haiku-4-5");
		expect(calls[0]?.model).toBe("haiku");
		expect(calls[0]?.input).toContain("file-1");
		expect(juror.worstCaseUsd(asked)).toBe(0);
	});

	test("answers a truncated packet without running the process", async () => {
		const juror = claudeCliJuror({
			run: () => {
				throw new Error("process touched");
			},
		});
		expect((await juror.ask(packet("t", true), 1)).truncated).toBe(true);
	});

	test("retries twice with backoff and then succeeds", async () => {
		const sleeps: number[] = [];
		let tries = 0;
		const juror = claudeCliJuror({
			sleep: async (ms) => void sleeps.push(ms),
			run: () => {
				tries += 1;
				return tries < 3
					? { status: 1, stdout: "", stderr: "boom" }
					: ok(envelope('{"verdict":"supports"}'));
			},
		});
		const answer = await juror.ask(asked, 1);
		expect(answer.attempts).toBe(3);
		expect(sleeps).toEqual([1000, 2000]);
	});

	test("gives up after the retries with the exit class", async () => {
		const juror = claudeCliJuror({
			sleep: noSleep,
			run: () => ({ status: 2, stdout: "", stderr: "x" }),
		});
		const failure = (await juror.ask(asked, 1).catch((e: unknown) => e)) as AskFailure;
		expect([failure.errorClass, failure.attempts]).toEqual(["exit-2", 3]);
	});

	test("does not retry a missing binary or a rejected login", async () => {
		let tries = 0;
		const missing = claudeCliJuror({
			sleep: noSleep,
			run: () => {
				tries += 1;
				return { status: null, stdout: "", stderr: "", error: "ENOENT" };
			},
		});
		const a = (await missing.ask(asked, 1).catch((e: unknown) => e)) as AskFailure;
		expect([a.errorClass, tries]).toEqual(["missing-binary", 1]);
		const login = claudeCliJuror({
			sleep: noSleep,
			run: () => ({
				status: 1,
				stdout: envelope("Invalid API key", { is_error: true }),
				stderr: "",
			}),
		});
		const b = (await login.ask(asked, 1).catch((e: unknown) => e)) as AskFailure;
		expect([b.errorClass, b.attempts]).toEqual(["auth", 1]);
	});

	test("classes a rate limit, a timeout and an unreadable reply", async () => {
		const classOf = async (result: ProcessResult): Promise<string> => {
			const juror = claudeCliJuror({ sleep: noSleep, run: () => result });
			return ((await juror.ask(asked, 1).catch((e: unknown) => e)) as AskFailure).errorClass;
		};
		expect(
			await classOf({
				status: 1,
				stdout: JSON.stringify({ result: "limit", is_error: true, api_error_status: 429 }),
				stderr: "",
			}),
		).toBe("usage-limit");
		expect(await classOf({ status: 1, stdout: "", stderr: "429 rate limit" })).toBe("exit-1");
		expect(await classOf({ status: null, stdout: "", stderr: "", error: "ETIMEDOUT" })).toBe(
			"timeout",
		);
		expect(await classOf(ok(envelope("no json here")))).toBe("no-verdict");
		expect(await classOf(ok("not an envelope"))).toBe("bad-envelope");
	});
});

describe("claude process boundary", () => {
	test("passes only the allow-listed environment variables", () => {
		const env = cliEnv({
			PATH: "/bin",
			HOME: "/h",
			LANG: "C",
			TERM: "x",
			TMPDIR: "/t",
			OPENROUTER_API_KEY: "k",
			ANTHROPIC_API_KEY: "k",
			ANTHROPIC_AUTH_TOKEN: "k",
			SECRET: "k",
		});
		expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "TERM", "TMPDIR"]);
		expect(CLI_ENV_ALLOWLIST).toContain("HTTPS_PROXY");
		expect(cliEnv({})).toEqual({});
	});

	test("reports a missing binary without throwing", () => {
		const saved = process.env.PATH;
		process.env.PATH = "/nonexistent";
		try {
			expect(spawnClaude({ model: "haiku", system: "s", input: "i" }).error).toBe("ENOENT");
		} finally {
			process.env.PATH = saved;
		}
	});

	test("the CLI rubric names the question text and the record's juror picks it", () => {
		expect(CLI_RUBRIC).toMatch(/^trellis-harness-cli-v1:[0-9a-f]{12}$/);
		expect(rubricOf("claude-cli")).toBe(CLI_RUBRIC);
		expect(rubricOf("jev")).not.toBe(CLI_RUBRIC);
	});
});

describe("parsers", () => {
	test("parseVerdict accepts only the three verdicts", () => {
		expect(parseVerdict('{"verdict":"supports"}')).toBe("supports");
		expect(parseVerdict('{"verdict":"maybe"}')).toBeUndefined();
		expect(parseVerdict("{")).toBeUndefined();
		expect(parseVerdict("none")).toBeUndefined();
	});

	test("parseEnvelope reads text, models and usage, and rejects other shapes", () => {
		const parsed = parseEnvelope(envelope("hi"));
		expect([parsed?.text, parsed?.model, parsed?.isError]).toEqual([
			"hi",
			"claude-haiku-4-5",
			false,
		]);
		expect(parseEnvelope("[]")).toBeUndefined();
		expect(parseEnvelope("nope")).toBeUndefined();
	});

	test("builds a prompt from the packet's question and excerpts", () => {
		expect(cliPrompt(asked)).toContain("class A:");
		expect(() => cliPrompt({ ...asked, kind: "aposd.unknown" })).toThrow(/no question/);
	});
});
