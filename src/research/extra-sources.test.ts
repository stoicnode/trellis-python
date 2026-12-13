import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import { triageRecordsIn } from "./aposd-triage.ts";
import { blindItems, HostLog, keyRows } from "./extra-sources.ts";
import {
	isMinedSubject,
	minedCommits,
	mineRepository,
	unitsInDiff,
} from "./extra-sources-commits.ts";
import { loadTryceratops } from "./extra-sources-external.ts";
import { commentKind, type FetchFn, harvestHf, idRows, tripletsOf } from "./extra-sources-hf.ts";
import { harvestPylint, readPylintPairs } from "./extra-sources-pylint.ts";
import { checkHardNegatives, formatHardNegatives } from "./hard-negatives.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temp(): string {
	const root = mkdtempSync(join(tmpdir(), "extra-test-"));
	roots.push(root);
	return root;
}

function put(root: string, files: Record<string, string>): void {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
}

const page = (rows: Array<Record<string, unknown>>, total: number) => ({
	rows: rows.map((row, i) => ({ row_idx: i, row })),
	num_rows_total: total,
});

describe("HuggingFace code-review source", () => {
	test("classifies review comments by keyword", () => {
		expect(commentKind("this is just a wrapper, remove it")).toBe("shallow-module");
		expect(commentKind("please don't swallow the error")).toBe("exception-density");
		expect(commentKind("rename this variable")).toBeNull();
	});

	test("keeps python triplets and turns a match into a positive and a paired negative", () => {
		const { triplets } = tripletsOf(
			page(
				[
					{
						comment: "bare except here",
						before: "try:\n  f()\nexcept:\n  pass",
						after: "f()",
						language: "Python",
					},
					{ comment: "bare except here", before: "x", after: "y", language: "Go" },
					{ comment: "nit", before: "a", after: "b", language: "python" },
				],
				3,
			),
		);
		expect(triplets).toHaveLength(2);
		expect(triplets.map((t) => t.index)).toEqual([0, 2]);
	});

	test("harvests through an injected fetch and commits only ids and hashes", async () => {
		const rows = [
			{ comment: "adds nothing, just a wrapper", before: "class A: ...", after: "def a(): ..." },
		];
		const calls: string[] = [];
		const fetchFn: FetchFn = async (url) => {
			calls.push(url);
			return { ok: true, status: 200, json: async () => page(rows, 1) };
		};
		const log = new HostLog();
		const result = await harvestHf(fetchFn, log, 1000);
		expect(result.complete).toBe(true);
		expect(result.items.map((i) => i.role)).toEqual(["candidate-positive", "paired-negative"]);
		expect(calls[0]).toContain("datasets-server.huggingface.co");
		const ids = idRows(result.items);
		expect(JSON.stringify(ids)).not.toContain("class A");
		expect(ids[0]?.sha256).toHaveLength(64);
		expect(log.entries[0]?.ok).toBe(true);
	});

	test("records a refused host and returns what it has", async () => {
		const log = new HostLog();
		const refused: FetchFn = async () => ({ ok: false, status: 403, json: async () => ({}) });
		const result = await harvestHf(refused, log, 1000);
		expect(result.complete).toBe(false);
		expect(log.entries[0]).toMatchObject({ host: "datasets-server.huggingface.co", ok: false });
		const thrown = new HostLog();
		await harvestHf(async () => Promise.reject(new Error("blocked")), thrown, 10);
		expect(thrown.entries[0]?.detail).toContain("blocked");
	});
});

describe("blind items and key", () => {
	test("keep the code out of the key and the hint out of the blind file", async () => {
		const log = new HostLog();
		const fetchFn: FetchFn = async () => ({
			ok: true,
			status: 200,
			json: async () => page([{ comment: "just a wrapper", before: "SECRET_CODE", after: "y" }], 1),
		});
		const { items } = await harvestHf(fetchFn, log, 100);
		expect(JSON.stringify(keyRows(items))).not.toContain("SECRET_CODE");
		expect(JSON.stringify(blindItems(items))).toContain("SECRET_CODE");
		expect(JSON.stringify(blindItems(items))).not.toContain("review-comment keyword");
	});
});

describe("tryceratops fixtures", () => {
	test("loads the committed MIT fixtures as exception-density probes", async () => {
		const items = await loadTryceratops(join(import.meta.dir, "../../corpus/aposd-external"));
		expect(items.length).toBeGreaterThan(15);
		expect(items.every((i) => i.source === "extra:tryceratops" && i.role === "fixture")).toBe(true);
		expect(items.some((i) => i.hint === "except_pass")).toBe(true);
	});
});

describe("pylint pairs", () => {
	test("reads bad and good examples for the wanted symbols only", async () => {
		const root = temp();
		put(root, {
			"b/bare-except/bad.py": "try:\n    f()\nexcept:\n    pass\n",
			"b/bare-except/good.py": "try:\n    f()\nexcept OSError:\n    raise\n",
			"t/too-few-public-methods/bad.py": "class A:\n    def f(self): ...\n",
			"t/too-few-public-methods/good/a.py":
				"class A:\n    def f(self): ...\n    def g(self): ...\n",
			"u/unused-import/bad.py": "import os\n",
			"u/unused-import/good.py": "x = 1\n",
		});
		const items = await readPylintPairs(root, "abc");
		expect(items.map((i) => i.hint).sort()).toEqual([
			"bare-except",
			"bare-except",
			"too-few-public-methods",
			"too-few-public-methods",
		]);
		expect(
			items.find((i) => i.hint === "bare-except" && i.role === "paired-negative")?.pairId,
		).toBe(
			items.find((i) => i.hint === "bare-except" && i.role === "candidate-positive")?.pairId ?? "",
		);
	});

	test("notes a failed fetch in the host log and returns nothing", async () => {
		const log = new HostLog();
		expect(await harvestPylint(temp(), log, async () => null)).toEqual([]);
		expect(log.entries[0]).toMatchObject({ host: "github.com", ok: false });
	});
});

describe("commit mining", () => {
	test("matches simplifying subjects and exception clean-ups", () => {
		expect(isMinedSubject("Inline the proxy class")).toBe(true);
		expect(isMinedSubject("drop redundant try block")).toBe(true);
		expect(isMinedSubject("bump version")).toBe(false);
	});

	test("finds units from hunk headers and try/except lines", () => {
		const diff = [
			"+++ b/pkg/a.py",
			"@@ -3,2 +3,1 @@ class Box:",
			"-    x = 1",
			"+++ b/pkg/b.py",
			"@@ -9,2 +9,0 @@ def f():",
			"-    try:",
			"+++ b/README.md",
			"-    try:",
		].join("\n");
		expect(unitsInDiff(diff)).toEqual([
			{ path: "pkg/a.py", owner: "Box" },
			{ path: "pkg/b.py", owner: "module" },
		]);
	});

	test("mines parent and child versions from a real repository and skips held-out repos", async () => {
		const root = temp();
		await runGit(root, ["init", "-q", "-b", "main"]);
		put(root, { "pkg/a.py": "class Box:\n    def run(self):\n        return self.a.run()\n" });
		const git = (...args: string[]) =>
			Bun.spawn(["git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
				stdout: "pipe",
				stderr: "pipe",
			}).exited;
		await git("add", "-A");
		await git("commit", "-q", "-m", "initial");
		const pin = (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
		put(root, { "pkg/a.py": "class Box:\n    def run(self):\n        return 1\n" });
		await git("commit", "-qam", "inline the Box wrapper");
		const tip = (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
		expect(await minedCommits(root, pin, tip)).toHaveLength(1);
		const items = await mineRepository("click", root, { pin, tip, scope: "pkg" }, 10);
		expect(items.map((i) => i.role)).toEqual(["candidate-positive", "paired-negative"]);
		expect(items[0]?.text).toContain("self.a.run()");
		expect(items[1]?.text).toContain("return 1");
		put(root, { "pkg/tests/test_a.py": "class T:\n    def f(self):\n        return 2\n" });
		await git("add", "-A");
		await git("commit", "-qm", "inline test helper");
		const later = (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
		expect(await mineRepository("click", root, { pin: tip, tip: later, scope: "pkg" }, 10)).toEqual(
			[],
		);
		expect(await mineRepository("jinja", root, { pin, tip, scope: "pkg" }, 10)).toEqual([]);
	});
});

describe("hard negatives check", () => {
	test("accepts routed files and rejects flagged, exempt and empty ones", async () => {
		const root = temp();
		const wrapper = ["a", "b", "c", "d"].map(
			(n) => `    def ${n}(self):\n        return self.x.${n}()\n`,
		);
		put(root, {
			"flagged.py": `class Wrap:\n${wrapper.join("\n")}`,
			"empty.py": "X = 1\n",
		});
		const scan = await triageRecordsIn(root);
		const rows = checkHardNegatives(scan, ["flagged.py", "empty.py", "ghost.py"]);
		expect(rows.every((r) => !r.accepted)).toBe(true);
		expect(rows.find((r) => r.file === "empty.py")?.reason).toContain("all exempt");
		expect(rows.find((r) => r.file === "ghost.py")?.reason).toContain("no triaged unit");
		expect(formatHardNegatives(rows)).toContain("0 routed, 3 rejected of 3 files");
	});
});
