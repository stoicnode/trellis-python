import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../audit/index.ts";
import { cleanupRoots, roots } from "../metrics/aposd-fixtures.ts";
import { type ChangedFile, classifyChange, hasDesignNote } from "./gate.ts";
import { parsePatch } from "./git-diff.ts";
import { buildLedger, type CommitDiff } from "./ledger.ts";
import { reviewReport, runReview } from "./review.ts";
import { decide, fillCost, holds, ruleDigest, ruleSchema } from "./rules.ts";
import { DEFAULT_RULES } from "./rules-default.ts";

cleanupRoots();

const file = (
	path: string,
	added: string[] = [],
	removed: string[] = [],
	extra: Partial<ChangedFile> = {},
): ChangedFile => ({
	path,
	status: "M",
	similarity: null,
	added,
	removed,
	...extra,
});

describe("review rules", () => {
	test("holds is false for an absent fact, so an exception without evidence never applies", () => {
		expect(holds({ fact: "x", op: "truthy" }, {})).toBe(false);
		expect(holds({ fact: "a.length", op: "gte", value: 2 }, { a: [1, 2] })).toBe(true);
		expect(holds({ fact: "k", op: "in", value: ["a", "b"] }, { k: "b" })).toBe(true);
		expect(holds({ fact: "n", op: "lt", value: 3 }, { n: "2" })).toBe(false);
	});

	test("fills a cost from facts and refuses an unproven placeholder", () => {
		expect(fillCost("{n} of {xs.length} ({xs})", { n: 2, xs: ["a", "b"] })).toBe("2 of 2 (a, b)");
		expect(fillCost("{missing} copies", { n: 2 })).toBeNull();
	});

	test("downgrades a blocking rule whose cost cannot be filled", () => {
		const rule = ruleSchema.parse({
			id: "r",
			kind: "k",
			outcome: "blocking",
			cost: "{gone} copies",
		});
		const decision = decide("k", {}, [rule]);
		expect(decision.outcome).toBe("non-blocking");
		expect(decision.trail[0]?.note).toContain("cost unproven");
	});

	test("rejects a blocking rule without a cost template", () => {
		expect(ruleSchema.safeParse({ id: "r", kind: "k", outcome: "blocking" }).success).toBe(false);
	});

	test("records every rule evaluated and the exception that applied", () => {
		const rules = ruleSchema.array().parse([
			{ id: "a", kind: "other", outcome: "dismiss" },
			{ id: "b", kind: "k", unless: [{ fact: "iface", op: "truthy" }], outcome: "non-blocking" },
			{ id: "c", kind: "k", outcome: "dismiss" },
		]);
		const decision = decide("k", { iface: true }, rules);
		expect(decision).toMatchObject({ outcome: "dismiss", rule: "c" });
		expect(decision.trail.map((t) => t.result)).toEqual([
			"not-this-kind",
			"exception-applied",
			"matched",
		]);
	});

	test("digest changes with the table and not with evaluation", () => {
		expect(ruleDigest(DEFAULT_RULES)).toBe(ruleDigest([...DEFAULT_RULES]));
		expect(ruleDigest(DEFAULT_RULES)).not.toBe(ruleDigest(DEFAULT_RULES.slice(1)));
	});
});

describe("review gate", () => {
	test("exempts a rename-only change, a no-source change and a tiny change without surface delta", () => {
		expect(
			classifyChange([file("a.py", [], [], { status: "R", similarity: 100 })]).reasons,
		).toEqual(["rename only"]);
		expect(classifyChange([file("README.md", ["x"])]).status).toBe("exempt");
		expect(classifyChange([file("a.py", ["    x = 1", "# note"], ["    x = 2"])]).status).toBe(
			"exempt",
		);
	});

	test("gates a public-surface change and a large change", () => {
		const surface = classifyChange([file("a.py", ["def public(a):"])]);
		expect(surface).toMatchObject({ status: "gated", surfaceDelta: ["a.py: public"] });
		expect(classifyChange([file("a.py", ["def _private(a):"])]).status).toBe("exempt");
		expect(
			classifyChange([
				file(
					"a.py",
					Array.from({ length: 6 }, (_, i) => `x${i} = 1`),
				),
			]).status,
		).toBe("gated");
		expect(classifyChange([file("new.py", ["x = 1"], [], { status: "A" })]).status).toBe("gated");
	});

	test("finds a design note heading", () => {
		expect(hasDesignNote("Intro\n\n## Design note\nbecause")).toBe(true);
		expect(hasDesignNote("a design note in prose")).toBe(false);
	});

	test("parses a unified patch", () => {
		const patch = [
			"diff --git a/old.py b/new.py",
			"similarity index 100%",
			"rename from old.py",
			"rename to new.py",
			"diff --git a/x.py b/x.py",
			"index 1..2 100644",
			"--- a/x.py",
			"+++ b/x.py",
			"@@ -1 +1,2 @@",
			"-old",
			"+new",
			"+more",
			"",
		].join("\n");
		expect(parsePatch(patch)).toEqual([
			{ path: "new.py", status: "R", similarity: 100, added: [], removed: [] },
			{ path: "x.py", status: "M", similarity: null, added: ["new", "more"], removed: ["old"] },
		]);
	});
});

describe("review ledger", () => {
	const small = (path: string): ChangedFile => file(path, ["    x = 1"]);
	const big = (path: string): ChangedFile =>
		file(
			path,
			Array.from({ length: 9 }, (_, i) => `y${i} = 1`),
		);

	test("counts the run of exempt commits since the last gated one and forces review at the limit", () => {
		const commits: CommitDiff[] = [
			...Array.from({ length: 10 }, (_, i) => ({ sha: `e${i}`, files: [small("m.py")] })),
			{ sha: "gated", files: [big("m.py")] },
			{ sha: "older", files: [small("m.py")] },
		];
		const [entry] = buildLedger(commits, new Map([["m.py", 1000]]));
		expect(entry).toMatchObject({ path: "m.py", exemptCommits: 10, forced: true });
	});

	test("forces review when exempt lines reach 15% of the module", () => {
		const commits: CommitDiff[] = [
			{ sha: "a", files: [file("m.py", ["a = 1", "b = 2", "c = 3"])] },
		];
		expect(buildLedger(commits, new Map([["m.py", 20]]))[0]?.forced).toBe(true);
		expect(buildLedger(commits, new Map([["m.py", 200]]))[0]?.forced).toBe(false);
	});
});

async function auditedRepo(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-review-"));
	roots.push(root);
	const run = (...args: string[]) => {
		const out = Bun.spawnSync(["git", "-C", root, ...args], {
			env: {
				...process.env,
				GIT_AUTHOR_NAME: "d",
				GIT_AUTHOR_EMAIL: "d@e.c",
				GIT_COMMITTER_NAME: "d",
				GIT_COMMITTER_EMAIL: "d@e.c",
			},
		});
		if (out.exitCode !== 0) throw new Error(out.stderr.toString());
	};
	run("init", "-q", "-b", "main");
	await writeFile(join(root, "trellis.yaml"), "aposd:\n  enabled: true\n");
	await writeFile(
		join(root, "w.py"),
		"class W:\n    def a(self, x):\n        return self.i.a(x)\n    def b(self, x):\n        return self.i.b(x)\n    def c(self, x):\n        return self.i.c(x)\n",
	);
	run("add", "-A");
	run("commit", "-q", "-m", "base");
	await writeFile(
		join(root, "w.py"),
		(await Bun.file(join(root, "w.py")).text()) +
			"    def d(self, x):\n        return self.i.d(x)\n",
	);
	run("add", "-A");
	run("commit", "-q", "-m", "add d");
	return root;
}

describe("review of a saved report", () => {
	test("decides findings by rule, blocks a forwarding class with its cost and ranks by priority", async () => {
		const root = await auditedRepo();
		const report = await auditWorkspace(root);
		const result = reviewReport(report);
		const klass = result.findings.find((f) => f.kind === "aposd.pass-through-class");
		expect(klass).toMatchObject({ outcome: "blocking", rule: "pass-through-class" });
		expect(klass?.cost).toContain("4 of 4 public methods only forward");
		expect(result.findings[0]?.outcome).toBe("blocking");
		expect(result.counts.blocking).toBe(1);
		expect(result.priorityBasis).toBe("uniform");
		expect(result.gate).toBeNull();
	});

	test("gates the change against a base, demands a design note and honours a body file", async () => {
		const root = await auditedRepo();
		await writeFile(join(root, "report.json"), JSON.stringify(await auditWorkspace(root)));
		const bare = await runReview(join(root, "report.json"), { root, base: "HEAD~1" });
		expect(bare.gate?.status).toBe("gated");
		expect(bare.changeItems.map((i) => i.kind)).toEqual(["missing-design-note"]);
		await writeFile(join(root, "body.md"), "## Design note\nforwarding on purpose\n");
		const noted = await runReview(join(root, "report.json"), {
			root,
			base: "HEAD~1",
			bodyPath: join(root, "body.md"),
		});
		expect(noted.designNote).toBe(true);
		expect(noted.changeItems).toEqual([]);
	});
});

describe("trellis review CLI", () => {
	test("emits the review and exits 2 when something is blocking", async () => {
		const root = await auditedRepo();
		await writeFile(join(root, "report.json"), JSON.stringify(await auditWorkspace(root)));
		const run = async (...args: string[]) => {
			const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "../cli/main.ts"), ...args], {
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, TRELLIS_LOG_LEVEL: "silent" },
			});
			const [stdout, stderr] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			return { code: await proc.exited, stdout, stderr };
		};
		const json = await run("review", join(root, "report.json"), "--json");
		expect(json.code).toBe(2);
		expect(JSON.parse(json.stdout).counts.blocking).toBe(1);
		expect(json.stderr).toContain("blocking aposd.pass-through-class");
		const bad = await run("review", join(root, "missing.json"));
		expect(bad.code).toBe(1);
	});
});
