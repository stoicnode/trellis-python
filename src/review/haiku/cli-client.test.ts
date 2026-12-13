import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcessResult, ProcessRunner } from "../claude-cli.ts";
import { createClaudeCliHaikuClient } from "./cli-client.ts";
import type { HaikuRawFinding } from "./client.ts";
import { clientFor } from "./run.ts";
import { runHaikuStage } from "./stage.ts";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const request = { system: "SYS", files: "FILES", instruction: "INSTR" };
const answer: { findings: HaikuRawFinding[] } = {
	findings: [
		{
			category: "temporal-decomposition" as const,
			file: "file-1",
			quote: "raw = open(path).read()\nreturn parse(raw)",
			explanation: "read then parse",
		},
	],
};
const envelope = (text: string, extra: Record<string, unknown> = {}): ProcessResult => ({
	status: 0,
	stderr: "",
	stdout: JSON.stringify({
		result: text,
		usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 3 },
		...extra,
	}),
});
const noSleep = async () => {};

function script(results: ProcessResult[]): {
	run: ProcessRunner;
	calls: { model: string; system: string; input: string }[];
} {
	const calls: { model: string; system: string; input: string }[] = [];
	return {
		calls,
		run: (call) => {
			calls.push(call);
			return results[Math.min(calls.length - 1, results.length - 1)] as ProcessResult;
		},
	};
}

describe("claude-cli haiku client", () => {
	test("sends the prompt on stdin to the haiku model, reports no cost the CLI did not state and parses a fenced answer", async () => {
		const { run, calls } = script([envelope(`\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``)]);
		const reply = await createClaudeCliHaikuClient({ run, sleep: noSleep }).ask(request);
		expect(reply.findings).toEqual(answer.findings);
		expect(reply.usage).toEqual({ inputTokens: 8, outputTokens: 7 });
		expect(reply.model).toBeUndefined();
		expect(calls).toHaveLength(1);
		expect(calls[0]?.model).toBe("haiku");
		expect(calls[0]?.input).toBe("FILES\n\nINSTR");
		expect(calls[0]?.system).toStartWith("SYS");
		expect(calls[0]?.system).toContain("JSON");
	});

	test("retries with backoff on a transient failure and on unreadable answers", async () => {
		const waits: number[] = [];
		const { run, calls } = script([
			{ status: 1, stdout: "", stderr: "boom" },
			envelope("no json here"),
			envelope(JSON.stringify(answer)),
		]);
		const client = createClaudeCliHaikuClient({
			run,
			sleep: async (ms) => {
				waits.push(ms);
			},
		});
		expect((await client.ask(request)).findings).toHaveLength(1);
		expect(calls).toHaveLength(3);
		expect(waits).toEqual([1000, 2000]);
	});

	test("treats braces that are not JSON as an unreadable answer", async () => {
		const { run, calls } = script([envelope("{ not json }")]);
		const failure = await createClaudeCliHaikuClient({ run, sleep: noSleep })
			.ask(request)
			.catch((error: Error) => error);
		expect(calls).toHaveLength(3);
		expect((failure as Error).message).toBe("claude CLI request failed (no-json)");
	});

	test("gives up after the retries with the error class only", async () => {
		const { run, calls } = script([{ status: 1, stdout: "", stderr: "secret detail" }]);
		const failure = await createClaudeCliHaikuClient({ run, sleep: noSleep })
			.ask(request)
			.catch((error: Error) => error);
		expect(calls).toHaveLength(3);
		expect((failure as Error).message).toBe("claude CLI request failed (exit-1)");
		expect((failure as Error).message).not.toContain("secret");
	});

	test("does not retry a missing binary or a login failure and marks them fatal", async () => {
		const missing = script([{ status: null, stdout: "", stderr: "", error: "ENOENT" }]);
		const first = await createClaudeCliHaikuClient({ run: missing.run, sleep: noSleep })
			.ask(request)
			.catch((error: unknown) => error);
		expect(missing.calls).toHaveLength(1);
		expect(first).toMatchObject({
			fatal: true,
			message: expect.stringContaining("missing-binary"),
		});
		const auth = script([
			envelope("Invalid API key. Please run /login", { is_error: true, api_error_status: 401 }),
		]);
		const second = await createClaudeCliHaikuClient({ run: auth.run, sleep: noSleep })
			.ask(request)
			.catch((error: unknown) => error);
		expect(auth.calls).toHaveLength(1);
		expect(second).toMatchObject({ fatal: true, message: expect.stringContaining("auth") });
	});

	test("records the envelope cost and the resolved model", async () => {
		const { run } = script([
			envelope(JSON.stringify(answer), {
				total_cost_usd: 0.0123,
				modelUsage: { "claude-haiku-4-5-20251001": {} },
			}),
		]);
		const reply = await createClaudeCliHaikuClient({ run, sleep: noSleep }).ask(request);
		expect(reply.usage.cost).toBe(0.0123);
		expect(reply.model).toBe("claude-haiku-4-5-20251001");
	});

	test("does not turn a token count of 401 into a fatal login failure", async () => {
		const noisy = script([
			{
				status: 1,
				stdout: JSON.stringify({ result: "", usage: { input_tokens: 401, output_tokens: 429 } }),
				stderr: "processed 401 tokens in 529 ms",
			},
		]);
		const failure = await createClaudeCliHaikuClient({ run: noisy.run, sleep: noSleep })
			.ask(request)
			.catch((error: unknown) => error);
		expect(noisy.calls).toHaveLength(3);
		expect(failure).toMatchObject({ fatal: false, message: "claude CLI request failed (exit-1)" });
	});

	test("treats a usage limit as fatal for the stage and an overload as retryable", async () => {
		const limited = script([
			envelope("usage limit reached", { is_error: true, api_error_status: 429 }),
		]);
		const first = await createClaudeCliHaikuClient({ run: limited.run, sleep: noSleep })
			.ask(request)
			.catch((error: unknown) => error);
		expect(limited.calls).toHaveLength(1);
		expect(first).toMatchObject({ fatal: true, message: expect.stringContaining("usage-limit") });
		const busy = script([envelope("busy", { is_error: true, api_error_status: 529 })]);
		const second = await createClaudeCliHaikuClient({ run: busy.run, sleep: noSleep })
			.ask(request)
			.catch((error: unknown) => error);
		expect(busy.calls).toHaveLength(3);
		expect(second).toMatchObject({ fatal: false, message: expect.stringContaining("overloaded") });
	});

	test("stops sending and lists the rest as skipped after the time budget", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-haiku-cli-"));
		dirs.push(root);
		for (const name of ["a.py", "b.py", "c.py"]) await writeFile(join(root, name), "x = 1\n");
		let clock = 0;
		const { run, calls } = script([envelope(JSON.stringify({ findings: [] }))]);
		const result = await runHaikuStage(
			root,
			{ pairs: [], sweep: ["a.py", "b.py", "c.py"] },
			{
				client: createClaudeCliHaikuClient({
					run: (call) => {
						clock += 60_000;
						return run(call);
					},
					sleep: noSleep,
				}),
				provider: "claude-cli",
				model: "haiku",
				timeBudgetMs: 90_000,
				now: () => clock,
			},
		);
		expect(calls).toHaveLength(2);
		expect(result).toMatchObject({
			state: "incomplete",
			reason: expect.stringContaining("time budget"),
		});
		expect(result.state === "incomplete" && result.skipped.join("|")).toContain(
			"c.py (not sent: over the 1.5-minute time budget)",
		);
	});

	test("makes the stage stop sending after a fatal error and list the rest as skipped", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-haiku-cli-"));
		dirs.push(root);
		for (const name of ["a.py", "b.py"]) await writeFile(join(root, name), "x = 1\n");
		const { run, calls } = script([{ status: null, stdout: "", stderr: "", error: "ENOENT" }]);
		const result = await runHaikuStage(
			root,
			{ pairs: [], sweep: ["a.py", "b.py"] },
			{
				client: createClaudeCliHaikuClient({ run, sleep: noSleep }),
				provider: "claude-cli",
				model: "haiku",
			},
		);
		expect(calls).toHaveLength(1);
		expect(result).toMatchObject({ state: "incomplete", model: "haiku" });
		expect(result.state === "incomplete" && result.skipped.join("|")).toContain("b.py (not sent");
	});

	test("needs no API key for the claude-cli provider but still needs one for openrouter", () => {
		const saved = process.env.OPENROUTER_API_KEY;
		delete process.env.OPENROUTER_API_KEY;
		try {
			expect(clientFor({ provider: "claude-cli" })).toBeDefined();
			expect(clientFor({})).toBeUndefined();
			process.env.OPENROUTER_API_KEY = "k";
			expect(clientFor({ provider: "openrouter" })).toBeDefined();
		} finally {
			if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
			else process.env.OPENROUTER_API_KEY = saved;
		}
	});
});
