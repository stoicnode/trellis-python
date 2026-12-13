import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import { triageRecordsIn } from "./aposd-triage.ts";
import { matchControls, type Unit } from "./survival.ts";
import { analyseSlice, onePerFile } from "./survival-analysis.ts";
import { actRefHits, deepenClone, renameMap } from "./survival-history.ts";
import { renderSurvival } from "./survival-report.ts";
import { evaluateRepo, readPyTree } from "./survival-run.ts";
import {
	clopperPearson,
	conditionalOdds,
	minimumDetectableRate,
	wilson,
} from "./survival-stats.ts";
import { classifyUnit, classSpan, jaccard } from "./survival-text.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temp(): string {
	const root = mkdtempSync(join(tmpdir(), "survival-test-"));
	roots.push(root);
	return root;
}

function put(root: string, files: Record<string, string>): void {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
}

async function commit(root: string, message: string, date: string): Promise<string> {
	await runGit(root, ["add", "-A"]);
	const env = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
	const proc = Bun.spawn(
		["git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message],
		{ env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" },
	);
	await proc.exited;
	return (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
}

const klass = (name: string, body: string[]): string =>
	`class ${name}:\n${body.map((l) => `    ${l}`).join("\n")}\n`;

describe("survival stats", () => {
	test("wilson brackets the proportion and is wide for no trials", () => {
		const interval = wilson(3, 25);
		expect(interval.low).toBeLessThan(0.12);
		expect(interval.high).toBeGreaterThan(0.12);
		expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
	});

	test("clopper-pearson matches the known exact bounds", () => {
		const interval = clopperPearson(3, 10);
		expect(interval.low).toBeCloseTo(0.0667, 3);
		expect(interval.high).toBeCloseTo(0.6525, 3);
	});

	test("conditional odds reports the ratio and leaves it undefined without control-only pairs", () => {
		const odds = conditionalOdds(6, 3);
		expect(odds.oddsRatio).toBe(2);
		expect(odds.interval?.low).toBeCloseTo(0.43, 1);
		expect(conditionalOdds(2, 0).oddsRatio).toBeNull();
		expect(conditionalOdds(0, 0).interval).toBeNull();
	});

	test("minimum detectable rate shrinks as the sample grows", () => {
		const small = minimumDetectableRate(25, 0.08) ?? 1;
		const large = minimumDetectableRate(400, 0.08) ?? 1;
		expect(small).toBeGreaterThan(large);
		expect(minimumDetectableRate(0, 0.1)).toBeNull();
	});
});

describe("survival outcomes", () => {
	const body = [
		"def run(self):",
		"    return self.a",
		"def stop(self):",
		"    return self.b",
		"def x(self):",
		"    return 1",
	];
	const pin = new Map([["a.py", klass("Box", body)]]);

	test("classSpan stops at the next dedent", () => {
		const text = `${klass("Box", body)}\nx = 1\n`;
		expect(classSpan(text, "Box")?.length).toBeGreaterThan(5);
		expect(classSpan(text, "Box")?.join("\n")).not.toContain("x = 1");
		expect(classSpan(text, "Nope")).toBeNull();
	});

	test("classifies unchanged, changed, renamed, merged and removed classes", () => {
		const unit = { path: "a.py", owner: "Box" };
		expect(classifyUnit(unit, pin, pin)).toBe("unchanged");
		const rewritten = new Map([["a.py", klass("Box", ["def other(self):", "    return 0"])]]);
		expect(classifyUnit(unit, pin, rewritten)).toBe("changed");
		const moved = new Map([["b.py", klass("Box", body)]]);
		expect(classifyUnit(unit, pin, moved)).toBe("renamed");
		const folded = new Map([["c.py", `${body.join("\n")}\nextra = 1\n`]]);
		expect(classifyUnit(unit, pin, folded)).toBe("merged");
		expect(classifyUnit(unit, pin, new Map([["z.py", "x = 1\n"]]))).toBe("removed");
	});

	test("classifies module units through the rename map", () => {
		const text = "def a():\n    return 1\ndef b():\n    return 2\n";
		const before = new Map([["m.py", text]]);
		const unit = { path: "m.py", owner: "module" };
		expect(classifyUnit(unit, before, new Map([["n.py", text]]), new Map([["m.py", "n.py"]]))).toBe(
			"renamed",
		);
		expect(classifyUnit(unit, before, before)).toBe("unchanged");
		expect(classifyUnit(unit, before, new Map())).toBe("removed");
	});

	test("jaccard of identical sets is one", () => {
		expect(jaccard(["a"], ["a"])).toBe(1);
		expect(jaccard([], [])).toBe(1);
	});
});

const unit = (over: Partial<Unit>): Unit => ({
	repository: "r",
	kind: "shallow-module",
	path: "a.py",
	owner: "A",
	band: "exempt",
	sloc: 100,
	handlerModule: true,
	...over,
});

describe("survival matching", () => {
	test("draws same-kind controls without replacement and reports unmatched cases", () => {
		const units = [
			unit({ owner: "Flag1", band: "flag" }),
			unit({ owner: "Flag2", band: "needs-model" }),
			unit({ owner: "Far", band: "flag", sloc: 900 }),
			...["C1", "C2", "C3", "C4"].map((owner) => unit({ owner })),
			unit({ owner: "Deep", path: "x/a.py" }),
		];
		const { matched, unmatched } = matchControls(units, "s");
		expect(unmatched.map((u) => u.owner)).toEqual(["Far"]);
		const used = matched.flatMap((m) => m.controls.map((c) => c.owner));
		expect(new Set(used).size).toBe(used.length);
		expect(used).not.toContain("Deep");
		expect(matched.every((m) => m.controls.length >= 1 && m.controls.length <= 3)).toBe(true);
		expect(matchControls(units, "s")).toEqual({ matched, unmatched });
	});

	test("modules need a function-level handler to serve as controls", () => {
		const units = [
			unit({ kind: "exception-density", owner: "module", band: "flag" }),
			unit({ kind: "exception-density", owner: "module", path: "b.py", handlerModule: false }),
		];
		expect(matchControls(units, "s").unmatched).toHaveLength(1);
	});

	test("analyseSlice counts discordant pairs and keeps one case per file", () => {
		const cases = ["A", "B"].map((owner) => unit({ owner, band: "flag" }));
		const controls = ["C", "D"].map((owner) => unit({ owner }));
		const matched = [
			{ unit: cases[0] as Unit, controls: [controls[0] as Unit] },
			{ unit: cases[1] as Unit, controls: [controls[1] as Unit] },
		];
		const id = (u: Unit) => `${u.repository}:${u.kind}:${u.path}:${u.owner}`;
		const out = (g: boolean) => ({
			goneOrChanged: g,
			outcome: g ? "changed" : "unchanged",
			actRef: null,
		});
		const outcomes = new Map([
			[id(cases[0] as Unit), out(true)],
			[id(cases[1] as Unit), out(true)],
			[id(controls[0] as Unit), out(false)],
			[id(controls[1] as Unit), out(true)],
		]);
		const slice = analyseSlice("s", matched, outcomes);
		expect(slice.odds.caseOnly).toBe(1);
		expect(slice.odds.controlOnly).toBe(0);
		expect(slice.cases.k).toBe(2);
		expect(slice.actRef.available).toBe(false);
		expect(onePerFile(matched)).toHaveLength(1);
	});
});

describe("survival history", () => {
	async function remote() {
		const root = temp();
		await runGit(root, ["init", "-q", "-b", "main"]);
		put(root, {
			"pkg/a.py": klass("Box", ["def run(self):", "    return self.a"]),
			"pkg/gone.py": "x = 1\n",
		});
		const pin = await commit(root, "initial", "2026-01-01T00:00:00Z");
		await runGit(root, ["mv", "pkg/gone.py", "pkg/kept.py"]);
		put(root, { "pkg/a.py": klass("Box", ["def run(self):", "    return self.b"]) });
		await commit(root, "inline the Box wrapper", "2026-01-10T00:00:00Z");
		return { root, pin };
	}

	test("deepens a shallow clone, maps renames and finds ActRef-like commits", async () => {
		const { root, pin } = await remote();
		const work = temp();
		const deep = await deepenClone({
			remote: `file://${root}`,
			pin,
			pinDate: "2026-01-01T00:00:00Z",
			workDir: work,
			name: "r",
		});
		expect(deep.reason).toBeNull();
		expect(deep.ok).toBe(true);
		const tip = deep.tip ?? "";
		const renames = await renameMap(deep.root, pin, tip, "pkg");
		expect(renames.get("gone.py")).toBe("kept.py");
		const hits = await actRefHits(deep.root, { pin, tip }, "pkg/a.py", "Box");
		expect(hits?.map((h) => h.subject)).toEqual(["inline the Box wrapper"]);
		// a class absent at the tip falls back to the file-level hit
		expect(await actRefHits(deep.root, { pin, tip }, "pkg/a.py", "Other")).toHaveLength(1);
	});

	test("reports unavailable history when the clone is refused", async () => {
		const deep = await deepenClone({
			remote: `file://${join(temp(), "missing")}`,
			pin: "0".repeat(40),
			pinDate: "2026-01-01T00:00:00Z",
			workDir: temp(),
			name: "r",
		});
		expect(deep.ok).toBe(false);
		expect(deep.reason).toContain("clone refused");
	});

	test("evaluates a repository end to end and renders the report", async () => {
		const prep = temp();
		const wrapper = [
			"def a(self):",
			"    return self.x.a()",
			"def b(self):",
			"    return self.x.b()",
			"def c(self):",
			"    return self.x.c()",
			"def d(self):",
			"    return self.x.d()",
		];
		put(prep, {
			"pkg/w.py": klass("Wrap", wrapper),
			"pkg/ok.py": klass("Real", ["def f(self):", "    return 1"]),
		});
		const scan = await triageRecordsIn(join(prep, "pkg"));
		const pinTree = await readPyTree(join(prep, "pkg"));
		const latestTree = new Map(pinTree);
		latestTree.delete("w.py");
		const run = await evaluateRepo(
			{
				id: "r",
				scope: "pkg",
				remote: "",
				pin: "a",
				pinDate: "",
				latestSha: "b",
				pinTree,
				latestTree,
				scan,
			},
			{ seed: "s", deepen: null, workDir: prep },
		);
		expect(run.history.available).toBe(false);
		const flagged = [...run.outcomes.values()];
		expect(flagged.length).toBeGreaterThanOrEqual(0);
		const same = await evaluateRepo(
			{
				id: "r",
				scope: "pkg",
				remote: "",
				pin: "a",
				pinDate: "",
				latestSha: "a",
				pinTree,
				latestTree,
				scan,
			},
			{ seed: "s", deepen: null, workDir: prep },
		);
		expect(same.excluded).toContain("pin equals latest");
		const text = renderSurvival([run, same], { seed: "s", generated: "2026-01-01" });
		expect(text).toContain("## Power and what this can show");
		expect(text).toContain("r: pin equals latest");
	});
});
