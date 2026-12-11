import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpHaikuClient, type HaikuClient, type HaikuReply } from "./client.ts";
import { HAIKU_LIMITS, HAIKU_MODEL } from "./prompt.ts";
import { estimateTokens, runHaikuStage } from "./stage.ts";
import { locateQuote } from "./verify.ts";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const SOURCE =
	"def load(path):\n    raw = open(path).read()\n    return parse(raw)\n\n\ndef parse(raw):\n    return raw.split(',')\n";

async function repo(files: Record<string, string> = { "m.py": SOURCE }): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-haiku-"));
	dirs.push(root);
	for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
	return root;
}

const reply = (findings: HaikuReply["findings"]): HaikuReply => ({
	findings,
	usage: { inputTokens: 100, outputTokens: 10 },
});
const good = {
	category: "temporal-decomposition",
	quote: "raw = open(path).read()\nreturn parse(raw)",
	explanation: "read then parse",
} as const;
const bad = {
	category: "information-leakage",
	quote: "this is not in the source",
	explanation: "invented",
} as const;

function scripted(replies: HaikuReply[], prompts: string[] = []): HaikuClient {
	let index = 0;
	return {
		async ask(prompt) {
			prompts.push(prompt);
			const next = replies[Math.min(index, replies.length - 1)];
			index += 1;
			if (next === undefined) throw new Error("no reply");
			return next;
		},
	};
}

describe("quote verification", () => {
	test("finds a quote ignoring whitespace and returns its first line", () => {
		expect(locateQuote(SOURCE, "raw = open(path).read()\n    return parse(raw)")).toBe(2);
		expect(locateQuote(SOURCE, "return   raw.split(',')")).toBe(7);
		expect(locateQuote(SOURCE, "nothing like this")).toBeNull();
		expect(locateQuote(SOURCE, "   ")).toBeNull();
	});
});

describe("haiku stage", () => {
	test("keeps verified findings and drops invented quotes after one refill", async () => {
		const root = await repo();
		const prompts: string[] = [];
		const client = scripted([reply([good, bad]), reply([bad])], prompts);
		const result = await runHaikuStage(root, ["m.py"], { client });
		expect(result).toMatchObject({ state: "complete", files: 1, unverifiedDropped: 1 });
		expect(result.state === "complete" && result.findings).toEqual([
			{
				category: "temporal-decomposition",
				path: "m.py",
				line: 2,
				quote: good.quote,
				explanation: "read then parse",
			},
		]);
		expect(prompts).toHaveLength(2);
		expect(prompts[1]).toContain("not in the source");
		expect(result.state === "complete" && result.usage).toEqual({
			inputTokens: 200,
			outputTokens: 20,
		});
	});

	test("a refill that repairs the quote is kept and nothing is dropped", async () => {
		const root = await repo();
		const fixed = { ...bad, quote: "return raw.split(',')" };
		const result = await runHaikuStage(root, ["m.py"], {
			client: scripted([reply([bad]), reply([fixed])]),
		});
		expect(result).toMatchObject({ state: "complete", unverifiedDropped: 0 });
		expect(result.state === "complete" && result.findings.map((f) => f.line)).toEqual([7]);
	});

	test("skips modules over the token cap, tests, outside paths and the file limit", async () => {
		const big = "x = 1\n".repeat(
			Math.ceil((HAIKU_LIMITS.maxInputTokens * HAIKU_LIMITS.charsPerToken) / 6) + 10,
		);
		const root = await repo({ "big.py": big, "m.py": SOURCE });
		expect(estimateTokens(big)).toBeGreaterThan(HAIKU_LIMITS.maxInputTokens);
		const prompts: string[] = [];
		const result = await runHaikuStage(root, ["big.py", "m.py", "../x.py", "gone.py"], {
			client: scripted([reply([])], prompts),
		});
		expect(prompts).toHaveLength(1);
		expect(result.state === "complete" && result.skipped.join("|")).toMatch(
			/big\.py.*cap.*x\.py.*gone\.py/,
		);
	});

	test("dry run sends nothing and no client is unavailable", async () => {
		const root = await repo();
		const prompts: string[] = [];
		const dry = await runHaikuStage(root, ["m.py"], {
			client: scripted([reply([])], prompts),
			dryRun: true,
		});
		expect(dry).toMatchObject({ state: "dry-run", model: HAIKU_MODEL });
		expect(prompts).toHaveLength(0);
		expect(await runHaikuStage(root, ["m.py"], {})).toMatchObject({ state: "unavailable" });
	});

	test("a failing client leaves earlier results and an incomplete state", async () => {
		const root = await repo({ "a.py": SOURCE, "b.py": SOURCE });
		let calls = 0;
		const client: HaikuClient = {
			async ask() {
				calls += 1;
				if (calls === 2) throw new Error("HTTP 500");
				return reply([good]);
			},
		};
		const result = await runHaikuStage(root, ["a.py", "b.py"], { client });
		expect(result).toMatchObject({ state: "incomplete", files: 1, reason: "b.py: HTTP 500" });
	});
});

describe("haiku http client", () => {
	test("posts a Messages API request and parses the JSON reply", async () => {
		const seen: { key: string | null; version: string | null; body: Record<string, unknown> }[] =
			[];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				seen.push({
					key: request.headers.get("x-api-key"),
					version: request.headers.get("anthropic-version"),
					body: (await request.json()) as Record<string, unknown>,
				});
				return Response.json({
					content: [{ type: "text", text: `Here: ${JSON.stringify({ findings: [good] })}` }],
					usage: { input_tokens: 12, output_tokens: 3 },
				});
			},
		});
		try {
			const client = createHttpHaikuClient({
				apiKey: "k",
				endpoint: `http://localhost:${server.port}/`,
			});
			const root = await repo();
			const result = await runHaikuStage(root, ["m.py"], { client });
			expect(result.state === "complete" && result.findings).toHaveLength(1);
			expect(seen[0]).toMatchObject({
				key: "k",
				version: "2023-06-01",
				body: { model: "claude-haiku-5-5", temperature: 0 },
			});
			const junk = Bun.serve({
				port: 0,
				fetch: () =>
					Response.json({
						content: [{ type: "text", text: "no json" }],
						usage: { input_tokens: 1, output_tokens: 1 },
					}),
			});
			try {
				const broken = createHttpHaikuClient({
					apiKey: "k",
					endpoint: `http://localhost:${junk.port}/`,
				});
				expect(await runHaikuStage(root, ["m.py"], { client: broken })).toMatchObject({
					state: "incomplete",
				});
			} finally {
				junk.stop(true);
			}
		} finally {
			server.stop(true);
		}
	});
});
