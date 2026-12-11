import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReviewedFinding } from "../review.ts";
import { createHttpJevClient, type JevClient } from "./client.ts";
import { buildPackets } from "./packet.ts";
import { JEV_MODEL } from "./questions.ts";
import { runJevStage, verdictOf } from "./stage.ts";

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
			() => [],
		);
		expect(built.packets).toHaveLength(1);
		expect(built.packets[0]?.excerpts[0]?.text).toContain("class W");
		expect(built.skipped).toHaveLength(2);
		const again = await buildPackets(root, [finding()], () => []);
		expect(again.packets[0]?.id).toBe(built.packets[0]?.id);
	});
});

describe("jev stage", () => {
	test("dry run sends nothing; no client is unavailable", async () => {
		const root = await repo();
		const calls = { n: 0 };
		const dry = await runJevStage(root, [finding()], {
			client: fake(0.9, 0.9, calls),
			dryRun: true,
		});
		expect(dry).toMatchObject({ state: "dry-run" });
		expect(calls.n).toBe(0);
		expect(await runJevStage(root, [finding()], {})).toMatchObject({ state: "unavailable" });
	});

	test("returns verdicts and caches by packet hash", async () => {
		const root = await repo();
		const cacheDir = join(root, "cache");
		const calls = { n: 0 };
		const first = await runJevStage(root, [finding()], { client: fake(0.9, 0.9, calls), cacheDir });
		expect(first).toMatchObject({ state: "complete", usage: { inputTokens: 10 } });
		expect(first.state === "complete" && first.verdicts[0]).toMatchObject({
			verdict: "supports",
			cached: false,
		});
		const second = await runJevStage(root, [finding()], {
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
		const result = await runJevStage(root, [finding()], { client: failing });
		expect(result).toMatchObject({ state: "incomplete", reason: "HTTP 500", verdicts: [] });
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
			const result = await runJevStage(root, [finding()], { client });
			expect(result.state === "complete" && result.verdicts[0]?.verdict).toBe("supports");
			expect(seen[0]?.auth).toBe("Bearer k");
			expect(seen[0]?.body.model).toBe("typesafe/jev-1.14");
			expect(Object.keys(seen[0]?.body.questions ?? {})).toHaveLength(2);
			const bad = Bun.serve({ port: 0, fetch: () => Response.json({ nope: true }) });
			try {
				const broken = createHttpJevClient({
					apiKey: "k",
					endpoint: `http://localhost:${bad.port}/`,
				});
				expect(await runJevStage(root, [finding()], { client: broken })).toMatchObject({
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
