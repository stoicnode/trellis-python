import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HaikuClient } from "./client.ts";
import { HAIKU_LIMITS } from "./prompt.ts";
import { runHaikuStage } from "./stage.ts";
import { MIN_UNFLAGGED_LINES, unflaggedModules } from "./unflagged.ts";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const body = (lines: number) => Array.from({ length: lines }, (_, i) => `x${i} = ${i}\n`).join("");

async function repo(files: Record<string, string>): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-unflagged-"));
	dirs.push(root);
	for (const [name, text] of Object.entries(files)) {
		await mkdir(join(root, name, ".."), { recursive: true });
		await writeFile(join(root, name), text);
	}
	return root;
}

describe("unflagged modules", () => {
	test("lists the largest production modules without findings, deterministically", async () => {
		const root = await repo({
			"big.py": body(90),
			"mid.py": body(60),
			"tie_b.py": body(50),
			"tie_a.py": body(50),
			"flagged.py": body(200),
			"tiny.py": body(MIN_UNFLAGGED_LINES - 1),
			"__init__.py": body(100),
			"tests/test_big.py": body(300),
			"venv/lib.py": body(300),
			"pkg/deep.py": body(70),
		});
		expect(await unflaggedModules(root, new Set(["flagged.py"]), 4)).toEqual([
			"big.py",
			"pkg/deep.py",
			"mid.py",
			"tie_a.py",
		]);
	});
});

describe("haiku spend", () => {
	test("sums reported cost, records elapsed time and stops sending past the spend cap", async () => {
		const root = await repo({ "a.py": body(50), "b.py": body(50), "c.py": body(50) });
		let calls = 0;
		const client: HaikuClient = {
			async ask() {
				calls += 1;
				return {
					findings: [],
					usage: { inputTokens: 10, outputTokens: 1, cost: HAIKU_LIMITS.maxCostUsd + 0.01 },
				};
			},
		};
		const result = await runHaikuStage(
			root,
			{ pairs: [], sweep: ["a.py", "b.py"], unflagged: ["c.py"] },
			{ client },
		);
		expect(calls).toBe(1);
		expect(result.state === "complete" && result.usage.cost).toBeCloseTo(0.06, 5);
		expect(result.state === "complete" && result.elapsedMs).toBeGreaterThanOrEqual(0);
		expect(result.state === "complete" && result.skipped).toEqual([
			"b.py (over the $0.05 spend cap)",
			"c.py (over the $0.05 spend cap)",
		]);
	});

	test("sweeps unflagged modules after the flagged ones, within their own cap", async () => {
		const root = await repo({
			"a.py": body(50),
			"u1.py": body(50),
			"u2.py": body(50),
			"u3.py": body(50),
		});
		const seen: string[] = [];
		const client: HaikuClient = {
			async ask(request) {
				seen.push(request.files);
				return { findings: [], usage: { inputTokens: 1, outputTokens: 1 } };
			},
		};
		const result = await runHaikuStage(
			root,
			{ pairs: [], sweep: ["a.py"], unflagged: ["u1.py", "u2.py", "u3.py"] },
			{ client },
		);
		expect(result.state === "complete" && result.requests).toBe(1 + HAIKU_LIMITS.maxUnflagged);
	});
});
