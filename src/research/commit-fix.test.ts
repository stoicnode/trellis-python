import { describe, expect, test } from "bun:test";
import {
	CLIENT,
	CLIENT_BEFORE,
	CONSOLIDATED,
	categorise,
	KLASS,
	newRepo,
	REAL,
	REPEATED,
	USERS,
} from "./commit-fix.fixtures.ts";
import { commitPacketsJsonl, decide } from "./commit-fix.ts";
import type { KindDelta } from "./commit-fix-types.ts";

describe("the synthetic gold set (design intent unambiguous)", () => {
	test("inlining a pass-through class is pass-through-class with the Inline Class label", async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/wrap.py": KLASS("Wrap", 4), "pkg/app.py": `${CLIENT_BEFORE}\nV = 1\n` },
			"init",
		);
		const hash = await repo.commit(
			{ "pkg/wrap.py": null, "pkg/app.py": `${CLIENT(4)}\nV = 1\n` },
			"Inline wrapper",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("pass-through-class");
		expect(result.what).toContain("Inline Class");
		expect(result.packet).toBeNull();
	});

	test("removing forwarders whose callers now call the delegate is pass-through-method", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": KLASS("Svc", 4) + REAL(2) + USERS("svc") }, "init");
		const hash = await repo.commit(
			{ "pkg/s.py": KLASS("Svc", 1) + REAL(2) + USERS("svc.x") },
			"call the delegate directly",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("pass-through-method");
		const delta = result.deltas.find((d) => d.kind === "pass-through-method");
		expect([delta?.before, delta?.after, delta?.removed]).toEqual([4, 1, 3]);
	});

	test("consolidating repeated handlers is repeated-handler, not exception-density", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/h.py": REPEATED }, "init");
		const hash = await repo.commit({ "pkg/h.py": CONSOLIDATED }, "one handler");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("repeated-handler");
		const density = result.deltas.find((d) => d.kind === "exception-density");
		expect(density?.verdict).not.toBe("fixed");
	});

	test("a rename-only commit is no-design-problem and is labelled Rename Class", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/w.py": KLASS("Wrap", 4) }, "init");
		const hash = await repo.commit({ "pkg/w.py": KLASS("Relay", 4) }, "rename");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(result.what).toContain("Rename Class");
	});

	test("a reformat-only commit is no-design-problem and says reformat", async () => {
		const repo = await newRepo();
		const tight = KLASS("Wrap", 4) + REAL(1);
		await repo.commit({ "pkg/w.py": tight }, "init");
		const wrapped = tight.replace(
			/return self\.x\.(m\d+)\(v\)/g,
			"return self.x.$1(\n            v,\n        )",
		);
		const hash = await repo.commit({ "pkg/w.py": wrapped }, "black");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(result.reason).toContain("reformat");
		expect(result.what).toContain("Reformat");
	});

	test("two kinds fixed in one commit is mixed and lists both", async () => {
		const repo = await newRepo();
		await repo.commit(
			{
				"pkg/wrap.py": KLASS("Wrap", 4),
				"pkg/app.py": `${CLIENT_BEFORE}\nV = 1\n`,
				"pkg/h.py": REPEATED,
			},
			"init",
		);
		const hash = await repo.commit(
			{ "pkg/wrap.py": null, "pkg/app.py": `${CLIENT(4)}\nV = 1\n`, "pkg/h.py": CONSOLIDATED },
			"cleanup",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("mixed");
		expect([...result.kinds].sort()).toEqual(["pass-through-class", "repeated-handler"]);
	});
});

describe("moves are not fixes", () => {
	test("git mv of the file holding a shallow class is no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/wrap.py": KLASS("Wrap", 4) }, "init");
		const hash = await repo.move("pkg/wrap.py", "pkg/inner/wrap.py", "move");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(result.reason).toContain("rename or move");
	});

	test("git mv plus an edit of the same file keeps the class a move", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/wrap.py": KLASS("Wrap", 4) + REAL(1) }, "init");
		await repo.move("pkg/wrap.py", "pkg/inner/wrap.py", "move");
		const hash = await repo.commit(
			{ "pkg/inner/wrap.py": `"""Wrapper."""\n${KLASS("Wrap", 4) + REAL(1)}` },
			"docstring",
		);
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});

	test("moving a class out of its module into a new file is no-design-problem", async () => {
		const repo = await newRepo();
		const rest = `def helper(a):\n    total = 0\n    for i in a:\n        total += i\n    return total\n`;
		await repo.commit({ "pkg/m.py": `${rest}\n\n${KLASS("Wrap", 4)}` }, "init");
		const hash = await repo.commit(
			{ "pkg/m.py": rest, "pkg/wrap.py": KLASS("Wrap", 4) },
			"extract module",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(result.what).toContain("Move Class");
	});
});

describe("ambiguous and unmatched commits", () => {
	test("a class that triage no longer records is ambiguous and carries a capped packet", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/w.py": KLASS("Wrap", 12) }, "init");
		const hash = await repo.commit(
			{ "pkg/w.py": "class Wrap(Base):\n    def a(self):\n        return 1\n" },
			"rebase the class",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("ambiguous");
		expect(result.packet?.question).toContain("Answer yes or no");
		expect(result.packet?.before[0]?.path).toBe("pkg/w.py");
		expect(result.packet?.unit).not.toBeNull();
		const lines = commitPacketsJsonl([result]).trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] ?? "").hash).toBe(hash);
	});

	test("feature work that adds code and fixes nothing is no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/w.py": REAL(2) }, "init");
		const hash = await repo.commit({ "pkg/w.py": REAL(3) }, "feature");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(commitPacketsJsonl([result])).toBe("");
	});

	test("a deleted module with no absorber is a removal, not a fix", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/wrap.py": KLASS("Wrap", 4), "pkg/o.py": "V = 1\n" }, "init");
		const hash = await repo.commit({ "pkg/wrap.py": null }, "drop feature");
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});

	test("introducing forwarders is worsened and still no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/w.py": REAL(2) }, "init");
		const hash = await repo.commit({ "pkg/w.py": KLASS("Wrap", 4) + REAL(2) }, "add wrapper");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(result.deltas.some((d) => d.verdict === "worsened")).toBe(true);
	});
});

const delta = (kind: KindDelta["kind"], verdict: KindDelta["verdict"]): KindDelta => ({
	kind,
	verdict,
	before: 1,
	after: 0,
	removed: 0,
	added: 0,
	moved: 0,
	uncertain: 0,
	paths: [],
	notes: [],
});

describe("decide", () => {
	test("fixed with a worse kind is ambiguous, not a clean label", () => {
		const out = decide([
			delta("pass-through-class", "fixed"),
			delta("repeated-handler", "worsened"),
		]);
		expect(out.category).toBe("ambiguous");
		expect(out.kinds).toEqual(["pass-through-class"]);
	});

	test("only uncertain kinds are ambiguous and only worse kinds are no-design-problem", () => {
		expect(decide([delta("shallow-module", "ambiguous")]).category).toBe("ambiguous");
		expect(decide([delta("shallow-module", "worsened")]).reason).toContain("got worse");
		expect(decide([]).category).toBe("no-design-problem");
	});
});
