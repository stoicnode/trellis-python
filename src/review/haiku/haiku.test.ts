import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createHttpHaikuClient,
	type HaikuClient,
	type HaikuReply,
	type HaikuRequest,
} from "./client.ts";
import { HAIKU_LIMITS } from "./prompt.ts";
import { haikuPlan } from "./run.ts";
import { estimateTokens, type HaikuPlan, runHaikuStage } from "./stage.ts";
import { locateQuote } from "./verify.ts";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const SOURCE =
	"def load(path):\n    raw = open(path).read()\n    return parse(raw)\n\n\ndef parse(raw):\n    return raw.split(',')\n";
const OTHER = "def save(path, rows):\n    open(path, 'w').write(','.join(rows))\n";

async function repo(files: Record<string, string> = { "m.py": SOURCE }): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-haiku-"));
	dirs.push(root);
	for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
	return root;
}

const sweep = (...paths: string[]): HaikuPlan => ({ pairs: [], sweep: paths });
const reply = (findings: HaikuReply["findings"], extra: Partial<HaikuReply> = {}): HaikuReply => ({
	findings,
	usage: { inputTokens: 100, outputTokens: 10 },
	...extra,
});
const good = {
	category: "temporal-decomposition",
	file: "file-1",
	quote: "raw = open(path).read()\nreturn parse(raw)",
	explanation: "read then parse",
} as const;
const bad = {
	category: "information-leakage",
	file: "file-1",
	quote: "this is not in the source",
	explanation: "invented",
} as const;

function scripted(replies: HaikuReply[], seen: HaikuRequest[] = []): HaikuClient {
	let index = 0;
	return {
		async ask(request) {
			seen.push(request);
			const next = replies[Math.min(index, replies.length - 1)];
			index += 1;
			if (next === undefined) throw new Error("no reply");
			return next;
		},
	};
}

describe("quote verification", () => {
	test("finds a unique quote ignoring whitespace and rejects short, absent and repeated quotes", () => {
		expect(locateQuote(SOURCE, "raw = open(path).read()\n    return parse(raw)")).toBe(2);
		expect(locateQuote(SOURCE, "return   raw.split(',')")).toBe(7);
		expect(locateQuote(SOURCE, "nothing like this at all")).toBeNull();
		expect(locateQuote(SOURCE, "return")).toBeNull();
		expect(locateQuote(SOURCE, ")")).toBeNull();
		expect(locateQuote("x = compute(1)\ny = 2\nx = compute(1)\n", "x = compute(1)")).toBeNull();
	});
});

describe("haiku sweep", () => {
	test("keeps verified findings, masks the path, and drops invented quotes after one refill", async () => {
		const root = await repo();
		const seen: HaikuRequest[] = [];
		const client = scripted([reply([good, bad]), reply([bad])], seen);
		const result = await runHaikuStage(root, sweep("m.py"), { client });
		expect(result).toMatchObject({ state: "complete", requests: 1, unverifiedDropped: 1 });
		expect(result.state === "complete" && result.findings).toEqual([
			{
				category: "temporal-decomposition",
				path: "m.py",
				line: 2,
				quote: good.quote,
				explanation: "read then parse",
			},
		]);
		expect(seen).toHaveLength(2);
		expect(seen[1]?.instruction).toContain("not found exactly once");
		expect(seen[0]?.files).toBe(seen[1]?.files);
		expect(JSON.stringify(seen)).not.toContain("m.py");
		expect(seen[0]?.files).toContain('<file name="file-1">');
		expect(result.state === "complete" && result.usage).toEqual({
			inputTokens: 200,
			outputTokens: 20,
			cost: (200 * 0.1 + 20 * 0.5) / 1_000_000,
			costEstimated: true,
		});
	});

	test("a refill that repairs the quote is kept and nothing is dropped", async () => {
		const root = await repo();
		const fixed = { ...bad, quote: "return raw.split(',')" };
		const result = await runHaikuStage(root, sweep("m.py"), {
			client: scripted([reply([bad]), reply([fixed])]),
		});
		expect(result).toMatchObject({ state: "complete", unverifiedDropped: 0 });
		expect(result.state === "complete" && result.findings.map((f) => f.line)).toEqual([7]);
	});

	test("skips modules over the token cap, tests, outside paths and symlinks out of the root", async () => {
		const big = "x = 1\n".repeat(
			Math.ceil((HAIKU_LIMITS.maxInputTokens * HAIKU_LIMITS.charsPerToken) / 6) + 10,
		);
		const root = await repo({ "big.py": big, "m.py": SOURCE });
		const outside = await repo({ "secret.py": SOURCE });
		await mkdir(join(root, "pkg"));
		await symlink(join(outside, "secret.py"), join(root, "pkg", "link.py"));
		expect(estimateTokens(big)).toBeGreaterThan(HAIKU_LIMITS.maxInputTokens);
		const seen: HaikuRequest[] = [];
		const result = await runHaikuStage(root, sweep("big.py", "m.py", "../x.py", "pkg/link.py"), {
			client: scripted([reply([])], seen),
		});
		expect(seen).toHaveLength(1);
		expect(result.state === "complete" && result.skipped.join("|")).toMatch(
			/big\.py.*cap.*x\.py.*link\.py/,
		);
	});

	test("a refusal or cut-off skips the module, and a failing module does not end the run", async () => {
		const root = await repo({ "a.py": SOURCE, "b.py": SOURCE, "c.py": SOURCE });
		let calls = 0;
		const client: HaikuClient = {
			async ask() {
				calls += 1;
				if (calls === 1) return reply([], { skipped: "the answer was cut off (max_tokens)" });
				if (calls === 2) throw new Error("HTTP 500");
				return reply([good]);
			},
		};
		const result = await runHaikuStage(root, sweep("a.py", "b.py", "c.py"), { client });
		expect(result).toMatchObject({ state: "incomplete", requests: 3, reason: "b.py: HTTP 500" });
		expect(result.state === "incomplete" && result.findings.map((f) => f.path)).toEqual(["c.py"]);
		expect(result.state === "incomplete" && result.skipped.join("|")).toContain(
			"a.py (the answer was cut off",
		);
	});

	test("dry run sends nothing and no client is unavailable", async () => {
		const root = await repo();
		const seen: HaikuRequest[] = [];
		const dry = await runHaikuStage(root, sweep("m.py"), {
			client: scripted([reply([])], seen),
			dryRun: true,
		});
		expect(dry).toMatchObject({ state: "dry-run", requests: [{ kind: "sweep", files: ["m.py"] }] });
		expect(seen).toHaveLength(0);
		expect(await runHaikuStage(root, sweep("m.py"), {})).toMatchObject({ state: "unavailable" });
	});
});

describe("haiku pair request", () => {
	test("sends both files of an ask-agent pair in one request and verifies each quote in its own file", async () => {
		const root = await repo({ "reader.py": SOURCE, "writer.py": OTHER });
		const seen: HaikuRequest[] = [];
		const leak = [
			{
				category: "information-leakage",
				file: "file-1",
				quote: "return raw.split(',')",
				explanation: "comma format",
			},
			{
				category: "information-leakage",
				file: "file-2",
				quote: "','.join(rows)",
				explanation: "comma format",
			},
			{
				category: "information-leakage",
				file: "file-2",
				quote: "return raw.split(',')",
				explanation: "wrong file",
			},
		] as const;
		const plan: HaikuPlan = {
			pairs: [{ a: "reader.py", b: "writer.py", sharedCommits: 7, degreePercent: 80 }],
			sweep: [],
		};
		const result = await runHaikuStage(root, plan, {
			client: scripted([reply([...leak]), reply([])], seen),
		});
		expect(seen[0]?.files).toContain('<file name="file-1">');
		expect(seen[0]?.files).toContain('<file name="file-2">');
		expect(seen[0]?.instruction).toContain("7 commits (80% coupling)");
		expect(seen[0]?.system).toContain("encoded in both");
		expect(
			result.state === "complete" && result.findings.map((f) => `${f.path}:${f.line}`),
		).toEqual(["reader.py:7", "writer.py:2"]);
		expect(result).toMatchObject({ unverifiedDropped: 0 });
	});
});

describe("haiku http client", () => {
	test("posts structured output without sampling parameters and reads the JSON answer", async () => {
		const seen: { auth: string | null; body: Record<string, unknown> }[] = [];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				seen.push({
					auth: request.headers.get("authorization"),
					body: (await request.json()) as Record<string, unknown>,
				});
				return Response.json({
					choices: [
						{ finish_reason: "stop", message: { content: JSON.stringify({ findings: [good] }) } },
					],
					usage: { prompt_tokens: 12, completion_tokens: 3 },
				});
			},
		});
		try {
			const client = createHttpHaikuClient({
				apiKey: "k",
				endpoint: `http://localhost:${server.port}/`,
			});
			const root = await repo();
			const result = await runHaikuStage(root, sweep("m.py"), { client });
			expect(result.state === "complete" && result.findings).toHaveLength(1);
			const body = seen[0]?.body as Record<string, unknown>;
			expect(seen[0]).toMatchObject({ auth: "Bearer k" });
			expect(body).toMatchObject({ model: "z-ai/glm-5.3-flash", max_tokens: 8000, temperature: 0 });
			expect(body.reasoning).toEqual({ effort: "low" });
			expect(body.provider).toEqual({ require_parameters: true, data_collection: "deny" });
			expect(body.response_format).toMatchObject({
				type: "json_schema",
				json_schema: { strict: true },
			});
			expect((body.messages as { role: string }[]).map((m) => m.role)).toEqual(["system", "user"]);
		} finally {
			server.stop(true);
		}
	});

	test("turns max_tokens and refusal into skipped modules and malformed JSON into a failure", async () => {
		const answer = (stop: string, text: string, refusal?: string) =>
			Bun.serve({
				port: 0,
				fetch: () =>
					Response.json({
						choices: [{ finish_reason: stop, message: { content: text, refusal } }],
						usage: { prompt_tokens: 1, completion_tokens: 1 },
					}),
			});
		const root = await repo();
		for (const [stop, text, expected, refusal] of [
			["length", '{"findings":[', "cut off", undefined],
			["stop", "", "declined", "I can't help with that"],
		] as const) {
			const server = answer(stop, text, refusal);
			try {
				const client = createHttpHaikuClient({
					apiKey: "k",
					endpoint: `http://localhost:${server.port}/`,
				});
				const result = await runHaikuStage(root, sweep("m.py"), { client });
				expect(result.state === "complete" && result.skipped.join()).toContain(expected);
			} finally {
				server.stop(true);
			}
		}
		const junk = answer("stop", "no json");
		try {
			const client = createHttpHaikuClient({
				apiKey: "k",
				endpoint: `http://localhost:${junk.port}/`,
			});
			expect(await runHaikuStage(root, sweep("m.py"), { client })).toMatchObject({
				state: "incomplete",
			});
		} finally {
			junk.stop(true);
		}
	});
});

describe("haiku plan", () => {
	test("plans every distinct co-change pair even when findings share a file, once per pair", () => {
		const finding = (path: string, other: string) => ({
			kind: "aposd.co-change-without-import",
			path,
			range: { start: { line: 1, column: 1 }, end: { line: 1, column: 1 } },
			summary: "s",
			facts: { ownerKey: `pair:${path}|${other}`, other, sharedCommits: 6, couplingDegree: 0.5 },
		});
		const report = {
			findings: [
				finding("__init__.py", "compat.py"),
				finding("__init__.py", "help.py"),
				finding("help.py", "models.py"),
				finding("compat.py", "__init__.py"),
			],
		};
		const reviewed = report.findings.map((f) => ({
			kind: f.kind,
			path: f.path,
			line: 1,
			ownerKey: f.facts.ownerKey,
			outcome: "ask-agent",
		}));
		const plan = haikuPlan(report as never, { findings: reviewed } as never);
		expect(plan.pairs.map((p) => `${p.a}+${p.b}`)).toEqual([
			"__init__.py+compat.py",
			"__init__.py+help.py",
			"help.py+models.py",
		]);
		expect(plan.pairs[0]).toMatchObject({ sharedCommits: 6, degreePercent: 50 });
	});

	test("a failed refill keeps the findings the first round verified", async () => {
		const root = await repo();
		let calls = 0;
		const client: HaikuClient = {
			async ask() {
				calls += 1;
				if (calls === 2) throw new Error("HTTP 500");
				return reply([good, bad]);
			},
		};
		const result = await runHaikuStage(root, sweep("m.py"), { client });
		expect(result.state === "complete" && result.findings).toHaveLength(1);
		expect(result.state === "complete" && result.skipped.join()).toContain("refill request failed");
	});
});
