import { describe, expect, test } from "bun:test";
import {
	type Candidate,
	candidatesForRun,
	mergeTarget,
	oldestPerUnit,
	unitLine,
} from "./contrast-candidates.ts";
import type { Unit } from "./survival.ts";
import { unitId } from "./survival.ts";
import type { RepoRun } from "./survival-run.ts";
import type { Outcome } from "./survival-text.ts";

const CLASS =
	"class Box:\n    def a(self):\n        return 1\n\n    def b(self):\n        return 2\n";
const BODY = ["import os", "def one():", "    return 1", "def two():", "    return 2", "x = 3"];

const unit = (owner: string, path: string, band: Unit["band"] = "needs-model"): Unit => ({
	repository: "r@24m",
	kind: owner === "module" ? "exception-density" : "shallow-module",
	path,
	owner,
	band,
	sloc: 6,
	handlerModule: true,
});

function run(units: Unit[], outcomes: Record<string, Outcome>, pin = "a".repeat(40)): RepoRun {
	return {
		id: "r@24m",
		meta: { repo: "r", window: "24m", cohort: "manifest", latestDate: null },
		input: {
			remote: "https://github.com/o/r.git",
			pin,
			pinDate: "2024-01-01T00:00:00Z",
			latestSha: "b".repeat(40),
			scope: "pkg",
		},
		excluded: null,
		units,
		matching: { matched: [], unmatched: [] },
		outcomes: new Map(
			units.flatMap((u) => {
				const outcome = outcomes[`${u.path}:${u.owner}`];
				return outcome === undefined
					? []
					: [[unitId(u), { outcome, goneOrChanged: outcome !== "unchanged", actRef: null }]];
			}),
		),
		pinBadness: new Map(),
		history: { available: true, reason: null, tip: "b".repeat(40) },
	};
}

const tree = (files: Record<string, string>) => new Map(Object.entries(files));

describe("candidatesForRun", () => {
	const heldout = new Set(["held"]);

	test("pairs a flagged unit that changed with the same unit at the tip", () => {
		const found = candidatesForRun(
			run([unit("module", "m.py")], { "m.py:module": "changed" }),
			{ pin: tree({ "m.py": "a = 1\n" }), latest: tree({ "m.py": "a = 2\n" }), renames: new Map() },
			heldout,
		);
		expect(found.candidates).toHaveLength(1);
		const { contrast } = found.candidates[0] as Candidate;
		expect(contrast).toMatchObject({
			kind: "exception-density",
			source: "history",
			cluster: "r:pkg/m.py",
			heldout: false,
			violation: { dir: "r/24m/pkg", path: "m.py", owner: "module", line: 1, band: "needs-model" },
			clean: { dir: "r/tip/pkg", path: "m.py", owner: "module", line: 1 },
			meta: { window: "24m", via: "changed" },
		});
	});

	test("follows a rename and finds a class by its start line", () => {
		const { candidates } = candidatesForRun(
			run([unit("Box", "old.py", "flag")], { "old.py:Box": "changed" }),
			{
				pin: tree({ "old.py": `x = 1\n${CLASS}` }),
				latest: tree({ "new.py": CLASS }),
				renames: new Map([["old.py", "new.py"]]),
			},
			heldout,
		);
		expect(candidates[0]?.contrast.violation).toMatchObject({
			owner: "Box",
			line: 2,
			band: "flag",
		});
		expect(candidates[0]?.contrast.clean).toMatchObject({ path: "new.py", line: 1 });
	});

	test("leaves out exempt units, unchanged units and units without an outcome", () => {
		const units = [
			unit("module", "a.py", "exempt"),
			unit("module", "b.py"),
			unit("module", "c.py"),
		];
		const { candidates, skips } = candidatesForRun(
			run(units, { "a.py:module": "changed", "b.py:module": "unchanged" }),
			{ pin: tree({}), latest: tree({}), renames: new Map() },
			heldout,
		);
		expect(candidates).toEqual([]);
		expect(skips).toEqual({ noTarget: 0, ambiguousMerge: 0 });
	});

	test("counts a changed unit whose tip file or class is not locatable", () => {
		const { candidates, skips } = candidatesForRun(
			run([unit("module", "m.py"), unit("Box", "c.py")], {
				"m.py:module": "changed",
				"c.py:Box": "changed",
			}),
			{
				pin: tree({ "m.py": "a=1\n", "c.py": CLASS }),
				latest: tree({ "c.py": "x = 1\n" }),
				renames: new Map(),
			},
			heldout,
		);
		expect(candidates).toEqual([]);
		expect(skips.noTarget).toBe(2);
	});

	test("takes a merged module only when exactly one tip file absorbed it", () => {
		const pin = tree({ "m.py": BODY.join("\n") });
		const one = candidatesForRun(
			run([unit("module", "m.py")], { "m.py:module": "merged" }),
			{
				pin,
				latest: tree({ "z.py": `${BODY.join("\n")}\ny = 1\n`, "q.py": "k = 1\n" }),
				renames: new Map(),
			},
			heldout,
		);
		expect(one.candidates[0]?.contrast.clean.path).toBe("z.py");
		expect(one.candidates[0]?.contrast.meta.via).toBe("merged");
		const two = candidatesForRun(
			run([unit("module", "m.py"), unit("Box", "c.py")], {
				"m.py:module": "merged",
				"c.py:Box": "merged",
			}),
			{
				pin: tree({ "m.py": BODY.join("\n"), "c.py": CLASS }),
				latest: tree({ "y.py": BODY.join("\n"), "z.py": BODY.join("\n") }),
				renames: new Map(),
			},
			heldout,
		);
		expect(two.candidates).toEqual([]);
		expect(two.skips.ambiguousMerge).toBe(2);
	});

	test("tags a held-out repository and skips an excluded run", () => {
		const base = run([unit("module", "m.py")], { "m.py:module": "changed" });
		const ctx = {
			pin: tree({ "m.py": "a = 1\n" }),
			latest: tree({ "m.py": "a = 2\n" }),
			renames: new Map(),
		};
		const held = candidatesForRun({ ...base, meta: { ...base.meta, repo: "held" } }, ctx, heldout);
		expect(held.candidates[0]?.contrast.heldout).toBe(true);
		const none = candidatesForRun({ ...base, excluded: "pin equals latest" }, ctx, heldout);
		expect(none.candidates).toEqual([]);
	});
});

describe("helpers", () => {
	test("mergeTarget needs a body of three lines and one clear home", () => {
		expect(mergeTarget(["a", "b"], tree({ "x.py": "a\nb\n" }), "m.py")).toBeNull();
		expect(mergeTarget(BODY, tree({ "x.py": BODY.join("\n") }), "x.py")).toBeNull();
		expect(mergeTarget(BODY, tree({ "x.py": BODY.join("\n") }), "m.py")).toBe("x.py");
	});

	test("unitLine is 1 for a module and the class line otherwise", () => {
		expect(unitLine("a = 1\n", "module")).toBe(1);
		expect(unitLine(`x = 1\n${CLASS}`, "Box")).toBe(2);
		expect(unitLine(CLASS, "Gone")).toBeNull();
		expect(unitLine(undefined, "Box")).toBeNull();
		expect(unitLine("class (:", "Box")).toBeNull();
	});

	test("oldestPerUnit keeps the oldest pin of a unit and orders by pair id", () => {
		const make = (pairId: string, pinDate: string, pin: string): Candidate => {
			const base = candidatesForRun(
				run([unit("module", "m.py")], { "m.py:module": "changed" }, pin),
				{ pin: tree({ "m.py": "a=1\n" }), latest: tree({ "m.py": "a=2\n" }), renames: new Map() },
				new Set(),
			).candidates[0] as Candidate;
			return { pinDate, contrast: { ...base.contrast, pairId } };
		};
		const kept = oldestPerUnit([
			make("pc-new", "2025-01-01T00:00:00Z", "c".repeat(40)),
			make("pc-old", "2024-01-01T00:00:00Z", "d".repeat(40)),
			make("pc-tie", "2024-01-01T00:00:00Z", "a".repeat(40)),
		]);
		expect(kept.map((c) => c.contrast.pairId)).toEqual(["pc-tie"]);
	});

	test("oldestPerUnit follows the tip unit through a rename", () => {
		const make = (pairId: string, pinDate: string, was: string): Candidate => {
			const base = candidatesForRun(
				run([unit("module", was)], { [`${was}:module`]: "changed" }, pairId.padEnd(40, "e")),
				{
					pin: tree({ [was]: "a=1\n" }),
					latest: tree({ "now.py": "a=2\n" }),
					renames: new Map([[was, "now.py"]]),
				},
				new Set(),
			).candidates[0] as Candidate;
			return { pinDate, contrast: { ...base.contrast, pairId } };
		};
		const kept = oldestPerUnit([
			make("pc-new", "2025-01-01T00:00:00Z", "new_name.py"),
			make("pc-old", "2024-01-01T00:00:00Z", "old_name.py"),
		]);
		expect(kept.map((c) => c.contrast.pairId)).toEqual(["pc-old"]);
	});
});
