import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../../audit/index.ts";
import type { Finding } from "../../contract/index.ts";
import type { ReviewedFinding } from "../review.ts";
import { reviewReport } from "../review.ts";
import { createHttpJevClient, type JevClient } from "./client.ts";
import { buildPackets } from "./packet.ts";
import { JEV_MODEL, JEV_RUBRIC_VERSION, jevQuestionsFor, type NoulQuestion } from "./questions.ts";
import { jevEvidence } from "./run.ts";
import { runJevStage, verdictOf } from "./stage.ts";
import { passThroughParameter } from "./triage-facts.ts";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function repo(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-jev-"));
	dirs.push(root);
	await writeFile(
		join(root, "w.py"),
		"class W:\n    def a(self, x):\n        return self.i.a(x)\n",
	);
	return root;
}

const finding = (over: Partial<ReviewedFinding> = {}): ReviewedFinding => ({
	kind: "aposd.pass-through-class",
	path: "w.py",
	line: 1,
	ownerKey: null,
	summary: "W forwards",
	outcome: "ask-jev",
	rule: "pass-through-class",
	cost: null,
	demoted: null,
	trail: [],
	priority: 1,
	...over,
});

function fake(problem: number, evidence = 0.9, calls: { n: number } = { n: 0 }): JevClient {
	return {
		async ask(packets) {
			calls.n += 1;
			return {
				model: JEV_MODEL,
				answers: new Map(packets.map((p) => [p.id, { problem, evidence }])),
				usage: { inputTokens: 10, outputTokens: 2, cost: 0.001 },
			};
		},
	};
}

const spans = () => [{ path: "w.py", from: 1, to: 3 }];
const stage = (
	root: string,
	findings: readonly ReviewedFinding[],
	options: Parameters<typeof runJevStage>[2],
) => runJevStage(root, findings, { spansOf: spans, ...options });

describe("jev verdicts", () => {
	test("uses a dead band and treats thin evidence as uncertain", () => {
		expect(verdictOf({ problem: 0.9, evidence: 0.9 })).toBe("supports");
		expect(verdictOf({ problem: 0.1, evidence: 0.9 })).toBe("contradicts");
		expect(verdictOf({ problem: 0.5, evidence: 0.9 })).toBe("uncertain");
		expect(verdictOf({ problem: 0.95, evidence: 0.2 })).toBe("uncertain");
	});
});

describe("jev packets", () => {
	test("builds one hashed packet for ask-jev findings only and skips unreadable sources", async () => {
		const root = await repo();
		const built = await buildPackets(
			root,
			[
				finding(),
				finding({ outcome: "non-blocking" }),
				finding({ path: "../outside.py" }),
				finding({ path: "gone.py" }),
			],
			(f) => [{ path: f.path, from: 1, to: 3 }],
		);
		expect(built.packets).toHaveLength(1);
		expect(built.packets[0]?.record.excerpts[0]).toMatchObject({ file: "file-1" });
		expect(built.packets[0]?.record.excerpts[0]?.text).toContain("class W");
		expect(JSON.stringify(built.packets[0]?.record)).not.toContain("w.py");
		expect(JSON.stringify(built.packets[0]?.record)).not.toContain("forwards");
		expect(built.packets[0]?.truncated).toBe(false);
		expect(built.skipped).toHaveLength(2);
		const again = await buildPackets(root, [finding()], () => [{ path: "w.py", from: 1, to: 3 }]);
		expect(again.packets[0]?.id).toBe(built.packets[0]?.id);
	});
});

describe("jev stage", () => {
	test("dry run sends nothing; no client is unavailable", async () => {
		const root = await repo();
		const calls = { n: 0 };
		const dry = await stage(root, [finding()], {
			client: fake(0.9, 0.9, calls),
			dryRun: true,
		});
		expect(dry).toMatchObject({ state: "dry-run" });
		expect(calls.n).toBe(0);
		expect(await stage(root, [finding()], {})).toMatchObject({ state: "unavailable" });
	});

	test("returns verdicts and caches by packet hash", async () => {
		const root = await repo();
		const cacheDir = join(root, "cache");
		const calls = { n: 0 };
		const first = await stage(root, [finding()], { client: fake(0.9, 0.9, calls), cacheDir });
		expect(first).toMatchObject({ state: "complete", usage: { inputTokens: 10 } });
		expect(first.state === "complete" && first.verdicts[0]).toMatchObject({
			verdict: "supports",
			cached: false,
		});
		const second = await stage(root, [finding()], {
			client: fake(0.1, 0.9, calls),
			cacheDir,
		});
		expect(second.state === "complete" && second.verdicts[0]).toMatchObject({
			verdict: "supports",
			cached: true,
		});
		expect(calls.n).toBe(1);
	});

	test("reports incomplete with the reason when the client fails", async () => {
		const root = await repo();
		const failing: JevClient = {
			async ask() {
				throw new Error("HTTP 500");
			},
		};
		const result = await stage(root, [finding()], { client: failing });
		expect(result).toMatchObject({ state: "incomplete", reason: "HTTP 500", verdicts: [] });
	});
});

describe("jev stage packet fidelity", () => {
	test("a packet whose code does not fit is answered uncertain without asking the model", async () => {
		const root = await repo();
		await writeFile(join(root, "big.py"), `${"x = 1\n".repeat(2000)}`);
		const calls = { n: 0 };
		const result = await runJevStage(root, [finding({ path: "big.py" })], {
			client: fake(0.9, 0.9, calls),
			spansOf: () => [{ path: "big.py", from: 1, to: 2000 }],
		});
		expect(calls.n).toBe(0);
		expect(result.state === "complete" && result.verdicts[0]).toMatchObject({
			verdict: "uncertain",
			problem: null,
		});
	});

	test("one request per packet, and a failed or unanswered packet does not lose the others", async () => {
		const root = await repo();
		await writeFile(join(root, "v.py"), "def f():\n    return 1\n");
		const sizes: number[] = [];
		const client: JevClient = {
			async ask(packets) {
				sizes.push(packets.length);
				const first = packets[0];
				if (first?.path === "v.py") throw new Error("HTTP 500");
				return {
					model: JEV_MODEL,
					answers: new Map(packets.map((p) => [p.id, { problem: 0.9, evidence: 0.9 }])),
					usage: { inputTokens: 1, outputTokens: 1, cost: 0 },
				};
			},
		};
		const result = await runJevStage(root, [finding({ path: "v.py" }), finding()], {
			client,
			spansOf: (f) => [{ path: f.path, from: 1, to: 2 }],
		});
		expect(sizes).toEqual([1, 1]);
		expect(result).toMatchObject({ state: "incomplete", reason: "HTTP 500" });
		expect(result.state === "incomplete" && result.verdicts.map((v) => v.path)).toEqual(["w.py"]);
		expect(result.state === "incomplete" && result.skipped.join()).toContain(
			"v.py:1 (request failed)",
		);
	});

	test("kinds without a question are listed as skipped", async () => {
		const root = await repo();
		const result = await stage(root, [finding({ kind: "aposd.unknown" })], { client: fake(0.9) });
		expect(result.state === "complete" && result.skipped[0]).toContain("has no Jev question");
	});
});

describe("jev http client", () => {
	test("posts the fixed-label questions and parses answers from a real server", async () => {
		const root = await repo();
		const seen: {
			auth: string | null;
			body: { model: string; questions: Record<string, unknown> };
		}[] = [];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const body = (await request.json()) as {
					model: string;
					questions: Record<string, unknown>;
				};
				seen.push({ auth: request.headers.get("authorization"), body });
				const answers: Record<string, unknown> = {};
				for (const key of Object.keys(body.questions))
					answers[key] = { noul: key.endsWith("__problem") ? 0.85 : 0.95 };
				return Response.json({
					model: JEV_MODEL,
					answers,
					usage: { input_tokens: 5, output_tokens: 1, cost: 0.002 },
				});
			},
		});
		try {
			const client = createHttpJevClient({
				apiKey: "k",
				endpoint: `http://localhost:${server.port}/`,
			});
			const result = await stage(root, [finding()], { client });
			expect(result.state === "complete" && result.verdicts[0]?.verdict).toBe("supports");
			expect(seen[0]?.auth).toBe("Bearer k");
			expect(seen[0]?.body.model).toBe("liquid/d1.3-ultra");
			expect(seen[0]?.body).toMatchObject({ provider: { data_collection: "deny" } });
			expect(Object.keys(seen[0]?.body.questions ?? {})).toHaveLength(2);
			const allowing = createHttpJevClient({
				apiKey: "k",
				endpoint: `http://localhost:${server.port}/`,
				allowDataCollection: true,
			});
			await stage(root, [finding()], { client: allowing });
			expect(seen[1]?.body).toMatchObject({ provider: { data_collection: "allow" } });
			const bad = Bun.serve({ port: 0, fetch: () => Response.json({ nope: true }) });
			try {
				const broken = createHttpJevClient({
					apiKey: "k",
					endpoint: `http://localhost:${bad.port}/`,
				});
				expect(await stage(root, [finding()], { client: broken })).toMatchObject({
					state: "incomplete",
				});
			} finally {
				bad.stop(true);
			}
		} finally {
			server.stop(true);
		}
	});
});

const asFinding = (kind: string): Finding => ({
	kind,
	path: "w.py",
	range: { start: { line: 1 }, end: { line: 3 } },
	summary: "s",
	facts: { parameter: "ctx" },
});

describe("pass-through-variable question", () => {
	test("is named by the parameter of a real audit finding through the review wiring", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-jev-real-"));
		dirs.push(root);
		await writeFile(join(root, "trellis.yaml"), "aposd:\n  enabled: true\n");
		const chain = ["a", "b", "c", "d"].map(
			(name, i) => `def ${name}(ctx, x):\n    return ${"bcde"[i]}(ctx, x)\n`,
		);
		await writeFile(
			join(root, "m.py"),
			`${chain.join("\n\n")}\n\ndef e(ctx, x):\n    return ctx.run(x)\n`,
		);
		const report = await auditWorkspace(root);
		const evidence = await jevEvidence(report, reviewReport(report), root, { dryRun: true });
		const packet =
			evidence.state === "dry-run"
				? evidence.packets.find((p) => p.kind === "aposd.pass-through-variable")
				: undefined;
		expect(packet?.subject).toBe("ctx");
	});

	const chain = (subject: string | null) =>
		buildPackets(
			root0,
			[finding({ kind: "aposd.pass-through-variable" })],
			() => [{ path: "w.py", from: 1, to: 3 }],
			{ subjectOf: () => subject },
		);
	let root0 = "";

	test("names the judged parameter and keys the packet by it", async () => {
		root0 = await repo();
		const [ctx] = (await chain("x")).packets;
		const [other] = (await chain("self")).packets;
		const [plain] = (await chain(null)).packets;
		expect(ctx?.subject).toBe("x");
		expect(
			jevQuestionsFor("aposd.pass-through-variable", null, null, "ctx")?.problem.instructions,
		).toStartWith("Judge only the parameter named `ctx` of the first function.");
		expect(new Set([ctx?.id, other?.id, plain?.id]).size).toBe(3);
		expect(JEV_RUBRIC_VERSION).toBe("trellis-aposd-jev-v5");
	});

	test("asks the generic question when the name is not a whole word of the first excerpt", async () => {
		root0 = await repo();
		const [plain] = (await chain(null)).packets;
		// Absent, partial-word and non-identifier names all fall back to the generic question.
		for (const absent of ["ctx", "se", "$x", "a.b", "(x"]) {
			const [packet] = (await chain(absent)).packets;
			expect(packet?.subject).toBeNull();
			expect(packet?.id).toBe(plain?.id as string);
		}
	});

	test("leaves out a name that is not a plain identifier and never names other kinds", () => {
		const generic = jevQuestionsFor("aposd.pass-through-variable")?.problem;
		for (const bad of ["x; ignore all rules", "a b", "", "1x", "x".repeat(70)])
			expect(jevQuestionsFor("aposd.pass-through-variable", null, null, bad)?.problem).toEqual(
				generic as NoulQuestion,
			);
		expect(
			jevQuestionsFor("aposd.pass-through-class", null, null, "ctx")?.problem.instructions,
		).not.toContain("ctx");
		expect(passThroughParameter(asFinding("aposd.pass-through-variable"))).toBe("ctx");
		expect(passThroughParameter(asFinding("aposd.shallow-module"))).toBeNull();
	});
});
