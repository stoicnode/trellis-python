import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../audit/index.ts";
import { cleanupRoots, roots } from "../metrics/aposd-fixtures.ts";
import { type ChangedFile, classifyChange, hasDesignNote } from "./gate.ts";
import { parsePatch, readRecentCommits } from "./git-diff.ts";
import type { CommitDiff } from "./ledger.ts";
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

	test("evaluates every comparison operator and treats non-numbers as failing an ordering", () => {
		const facts = { n: 3, s: "x", list: [1], empty: [], nothing: null };
		expect(holds({ fact: "n", op: "eq", value: 3 }, facts)).toBe(true);
		expect(holds({ fact: "n", op: "neq", value: 3 }, facts)).toBe(false);
		expect(holds({ fact: "n", op: "gt", value: 2 }, facts)).toBe(true);
		expect(holds({ fact: "n", op: "lt", value: 2 }, facts)).toBe(false);
		expect(holds({ fact: "n", op: "lte", value: 3 }, facts)).toBe(true);
		expect(holds({ fact: "s", op: "gte", value: 1 }, facts)).toBe(false);
		expect(holds({ fact: "n", op: "in", value: 3 }, facts)).toBe(false);
		expect(holds({ fact: "n", op: "falsy" }, facts)).toBe(false);
		expect(holds({ fact: "list", op: "nonempty" }, facts)).toBe(true);
		expect(holds({ fact: "empty", op: "nonempty" }, facts)).toBe(false);
		expect(holds({ fact: "s", op: "nonempty" }, facts)).toBe(true);
		expect(holds({ fact: "nothing", op: "nonempty" }, facts)).toBe(false);
		expect(holds({ fact: "s.length", op: "eq", value: 1 }, facts)).toBe(false);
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

const BLOCK_CLASS = {
	id: "block-class",
	kind: "aposd.pass-through-class",
	when: [{ fact: "forwarders.length", op: "gte", value: 3 }],
	unless: [],
	outcome: "blocking",
	cost: "{forwarders.length} of {publicMethods} public methods only forward",
};
const BLOCK_YAML = `aposd:
  enabled: true
review:
  rules:
    - id: block-class
      kind: aposd.pass-through-class
      when:
        - { fact: forwarders.length, op: gte, value: 3 }
      outcome: blocking
      cost: "{forwarders.length} of {publicMethods} public methods only forward"
`;

describe("review of a saved report", () => {
	test("the default table blocks nothing and routes a forwarding class to ask-jev", async () => {
		const root = await auditedRepo();
		const result = reviewReport(await auditWorkspace(root));
		const klass = result.findings.find((f) => f.kind === "aposd.pass-through-class");
		expect(klass).toMatchObject({ outcome: "ask-jev", rule: "pass-through-class" });
		expect(result.counts.blocking).toBe(0);
		expect(result.priorityBasis).toBe("uniform");
		expect(result.gate).toBeNull();
	});

	test("a configured blocking rule blocks with its filled cost when there is no change to scope to", async () => {
		const root = await auditedRepo();
		const rules = [ruleSchema.parse(BLOCK_CLASS)];
		const result = reviewReport(await auditWorkspace(root), { rules });
		const klass = result.findings.find((f) => f.kind === "aposd.pass-through-class");
		expect(klass).toMatchObject({ outcome: "blocking", demoted: null });
		expect(klass?.cost).toContain("4 of 4 public methods only forward");
	});

	test("scopes blocking to files the gated change touches and to nothing when the change is exempt", async () => {
		const root = await auditedRepo();
		const rules = [ruleSchema.parse(BLOCK_CLASS)];
		const report = await auditWorkspace(root);
		const gatedTouching = {
			files: [
				file(
					"w.py",
					Array.from({ length: 9 }, (_, i) => `v${i} = 1`),
				),
			],
			text: "",
		};
		const touched = reviewReport(report, { rules, change: gatedTouching });
		expect(touched.findings.find((f) => f.kind === "aposd.pass-through-class")?.outcome).toBe(
			"blocking",
		);
		const elsewhere = reviewReport(report, {
			rules,
			change: {
				files: [
					file(
						"other.py",
						Array.from({ length: 9 }, (_, i) => `v${i} = 1`),
					),
				],
				text: "",
			},
		});
		expect(elsewhere.findings.find((f) => f.kind === "aposd.pass-through-class")).toMatchObject({
			outcome: "non-blocking",
			demoted: "outside-change",
		});
		const exempt = reviewReport(report, {
			rules,
			change: { files: [file("README.md", ["x"])], text: "" },
		});
		expect(exempt.counts.blocking).toBe(0);
		expect(exempt.findings.find((f) => f.kind === "aposd.pass-through-class")?.demoted).toBe(
			"exempt-change",
		);
	});

	test("a forced ledger entry for a touched module gates an otherwise exempt change", async () => {
		const root = await auditedRepo();
		const report = await auditWorkspace(root);
		const tiny = (sha: string): CommitDiff => ({
			sha,
			files: [file("w.py", ["a = 1", "b = 2", "c = 3"])],
		});
		const result = reviewReport(report, {
			change: { files: [file("w.py", ["a = 1"])], text: "" },
			commits: [tiny("a"), tiny("b"), tiny("c")],
			moduleLines: new Map([["w.py", 60]]),
		});
		expect(result.gate?.status).toBe("gated");
		expect(result.changeItems.map((i) => i.kind)).toEqual(["missing-design-note"]);
		const untouched = reviewReport(report, {
			change: { files: [file("x.py", ["a = 1"])], text: "" },
			commits: [tiny("a"), tiny("b"), tiny("c")],
			moduleLines: new Map([["w.py", 60]]),
		});
		expect(untouched.gate?.status).toBe("exempt");
		expect(untouched.ledger).toEqual([]);
	});

	test("refuses a report without the aposd analysis and warns when HEAD differs from the audit", async () => {
		const root = await auditedRepo();
		const report = await auditWorkspace(root);
		const bare = { ...report, evidence: { completeness: "complete", analyses: [] } };
		expect(() => reviewReport(bare as never)).toThrow("no trellis.aposd analysis");
		const warned = reviewReport(
			{ ...report, repo: { ...report.repo, identity: "aaaaaaaaaaaa" } },
			{ head: "bbbbbbbbbbbb" },
		);
		expect(reviewReport(report, { head: "bbbbbbbbbbbb" }).warnings).toEqual([]);
		expect(warned.warnings[0]).toContain("audited at aaaaaaaaaaaa but HEAD is bbbbbbbbbbbb");
	});

	test("gates the change against a base, demands a design note and honours a body file", async () => {
		const root = await auditedRepo();
		await writeFile(join(root, "report.json"), JSON.stringify(await auditWorkspace(root)));
		const bare = await runReview(join(root, "report.json"), { root, base: "HEAD~1" });
		expect(bare.gate?.status).toBe("gated");
		expect(bare.inputs.head).toHaveLength(40);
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

	test("a design note in the PR body ends the exempt streak of the commits under review", async () => {
		const root = await auditedRepo();
		await writeFile(join(root, "report.json"), JSON.stringify(await auditWorkspace(root)));
		await writeFile(join(root, "body.md"), "## Design note\nreviewed\n");
		const result = await runReview(join(root, "report.json"), {
			root,
			base: "HEAD~1",
			bodyPath: join(root, "body.md"),
		});
		expect(result.ledger?.every((entry) => !entry.forced)).toBe(true);
		expect(result.designNote).toBe(true);
	});

	test("reads the change correctly when the repository sets diff.noprefix", async () => {
		const root = await auditedRepo();
		Bun.spawnSync(["git", "-C", root, "config", "diff.noprefix", "true"]);
		await writeFile(join(root, "report.json"), JSON.stringify(await auditWorkspace(root)));
		const result = await runReview(join(root, "report.json"), { root, base: "HEAD~1" });
		expect(result.gate).toMatchObject({ status: "gated", pythonFiles: 1 });
	});

	test("discovers review.rules from trellis.yaml at the root", async () => {
		const root = await auditedRepo();
		await writeFile(join(root, "trellis.yaml"), BLOCK_YAML);
		await writeFile(join(root, "report.json"), JSON.stringify(await auditWorkspace(root)));
		const result = await runReview(join(root, "report.json"), { root });
		expect(result.counts.blocking).toBe(1);
	});
});

describe("trellis review CLI", () => {
	test("emits the review and exits 2 when a configured rule blocks", async () => {
		const root = await auditedRepo();
		await writeFile(join(root, "trellis.yaml"), BLOCK_YAML);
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
		const json = await run("review", join(root, "report.json"), "--root", root, "--json");
		expect(json.code).toBe(2);
		expect(JSON.parse(json.stdout).counts.blocking).toBe(1);
		expect(json.stderr).toContain("blocking aposd.pass-through-class");
		const bad = await run("review", join(root, "missing.json"));
		expect(bad.code).toBe(1);
	});
});

describe("recent commits", () => {
	test("reads each commit message so a design note can clear the ledger", async () => {
		const root = await auditedRepo();
		await writeFile(join(root, "w.py"), "x = 1\n");
		Bun.spawnSync(["git", "-C", root, "add", "-A"]);
		Bun.spawnSync(["git", "-C", root, "commit", "-q", "-m", "bump\n\n## Design note\nok"], {
			env: {
				...process.env,
				GIT_AUTHOR_NAME: "d",
				GIT_AUTHOR_EMAIL: "d@e.c",
				GIT_COMMITTER_NAME: "d",
				GIT_COMMITTER_EMAIL: "d@e.c",
			},
		});
		const commits = await readRecentCommits(root, 5);
		expect(commits[0]?.message).toContain("## Design note");
		expect(commits[0]?.files.map((f) => f.path)).toEqual(["w.py"]);
		expect(commits[2]?.message?.trim()).toBe("base");
	});
});
