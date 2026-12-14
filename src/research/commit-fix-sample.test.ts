import { describe, expect, test } from "bun:test";
import { CLIENT, KLASS, newRepo, READER, REPEATED } from "./commit-fix.fixtures.ts";
import {
	bucketOf,
	type Drawn,
	matchControls,
	sampleRepository,
	structuralSignal,
	structureReasons,
	touchedLines,
} from "./commit-fix-sample.ts";
import type { CommitInput } from "./commit-fix-types.ts";

const input = (
	parent: Record<string, string>,
	child: Record<string, string>,
	renames: Record<string, string> = {},
): CommitInput => ({
	repository: "r",
	hash: "a".repeat(40),
	subject: "s",
	parent: new Map(Object.entries(parent)),
	child: new Map(Object.entries(child)),
	renames: new Map(Object.entries(renames)),
});

describe("structuralSignal", () => {
	test("counts a removed class, removed forwarders and removed handlers", () => {
		const parent = { "a.py": KLASS("Wrap", 3) + REPEATED };
		const child = { "a.py": READER(0) };
		const signal = structuralSignal(input(parent, child));
		expect(signal.classesRemoved).toBe(1);
		expect(signal.forwardersRemoved).toBe(3);
		expect(signal.handlersRemoved).toBe(3);
		expect(structureReasons(signal)).toHaveLength(3);
	});

	test("never goes negative and reports nothing for an unchanged file", () => {
		const text = KLASS("Wrap", 2);
		expect(structuralSignal(input({ "a.py": text }, { "a.py": text }))).toEqual({
			classesRemoved: 0,
			forwardersRemoved: 0,
			handlersRemoved: 0,
		});
		const grown = structuralSignal(input({ "a.py": "V = 1\n" }, { "a.py": text + REPEATED }));
		expect(grown).toEqual({ classesRemoved: 0, forwardersRemoved: 0, handlersRemoved: 0 });
	});

	test("one removed forwarder or handler is below the reporting floor", () => {
		const signal = structuralSignal(input({ "a.py": KLASS("W", 1) }, { "a.py": "V = 1\n" }));
		expect(structureReasons(signal)).toEqual(["1 class(es) removed"]);
	});
});

describe("touchedLines and bucketOf", () => {
	test("counts lines added plus removed across files, following renames", () => {
		const one = input({ "a.py": "a\nb\nc\n" }, { "a.py": "a\nb\nd\ne\n" });
		expect(touchedLines(one)).toBe(3);
		const moved = input({ "a.py": "a\nb\n" }, { "b.py": "a\nb\n" }, { "a.py": "b.py" });
		expect(touchedLines(moved)).toBe(0);
	});

	test("buckets by size", () => {
		expect([1, 10, 11, 50, 51, 200, 201].map(bucketOf)).toEqual([
			"1-10",
			"1-10",
			"11-50",
			"11-50",
			"51-200",
			"51-200",
			"200+",
		]);
	});
});

const drawn = (lines: number, arm: Drawn["arm"]): Drawn => ({
	input: input({ "a.py": "x\n" }, { "a.py": `${"y\n".repeat(lines)}` }),
	arm,
	structure: [],
	keyword: arm === "keyword",
	fallback: false,
});

describe("matchControls", () => {
	test("pairs a case with an unused control of its bucket and reports no fallback", () => {
		const out = matchControls([drawn(5, "keyword")], [drawn(100, "control"), drawn(4, "control")]);
		expect(out.controls).toHaveLength(1);
		expect(touchedLines(out.controls[0]?.input as CommitInput)).toBeLessThan(11);
		expect([out.fallbacks, out.unmatched]).toEqual([0, 0]);
	});

	test("falls back to another bucket, flags it and counts it", () => {
		const out = matchControls([drawn(5, "keyword")], [drawn(100, "control")]);
		expect(out.controls[0]?.fallback).toBe(true);
		expect([out.fallbacks, out.unmatched]).toEqual([1, 0]);
	});

	test("uses each control once and counts cases left without one", () => {
		const out = matchControls([drawn(5, "keyword"), drawn(6, "keyword")], [drawn(4, "control")]);
		expect([out.controls.length, out.fallbacks, out.unmatched]).toEqual([1, 0, 1]);
	});
});

describe("sampleRepository", () => {
	test("draws keyword by message, controls without it, structural by diff, and is repeatable", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/w.py": KLASS("Wrap", 4), "pkg/app.py": "V = 1\n" }, "init");
		await repo.commit({ "pkg/app.py": `${CLIENT(2)}\nV = 1\n` }, "Inline wrapper");
		await repo.commit({ "pkg/w.py": null }, "Drop the module");
		await repo.commit({ "pkg/app.py": `${CLIENT(2)}\nV = 2\n` }, "bump");
		await repo.commit({ "pkg/app.py": `${CLIENT(2)}\nV = 3\n` }, "bump again");
		const tip = (await Bun.$`git -C ${repo.root} rev-parse HEAD`.text()).trim();
		const spec = {
			repository: "r",
			root: repo.root,
			tip,
			sinceIso: "2000-01-01T00:00:00Z",
			scopes: [],
			seed: "s",
			quota: 1,
			maxExamine: 20,
		};
		const first = await sampleRepository(spec);
		const arms = (d: Drawn[], arm: Drawn["arm"]) => d.filter((x) => x.arm === arm);
		expect(arms(first.drawn, "keyword").map((d) => d.input.subject)).toEqual(["Inline wrapper"]);
		expect(arms(first.drawn, "control")).toHaveLength(1);
		expect(arms(first.drawn, "control").every((d) => !d.keyword)).toBe(true);
		expect(arms(first.drawn, "structural").map((d) => d.input.subject)).toEqual([
			"Drop the module",
		]);
		const again = await sampleRepository(spec);
		expect(again.drawn.map((d) => d.input.hash)).toEqual(first.drawn.map((d) => d.input.hash));
		expect(first.eligible).toBe(4);
	});
});
