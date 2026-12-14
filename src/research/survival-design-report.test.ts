import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { triageRecordsIn } from "./aposd-triage.ts";
import type { Unit } from "./survival.ts";
import { unitId } from "./survival.ts";
import { analyseSlice } from "./survival-analysis.ts";
import {
	baselineMatched,
	designPackets,
	interpretation,
	renderDesignFixed,
} from "./survival-design-report.ts";
import { buildPooled } from "./survival-pooled.ts";
import { renderPooledSurvival } from "./survival-pooled-report.ts";
import { evaluateRepo, type RepoRun, readPyTree } from "./survival-run.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function side(files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "design-report-"));
	roots.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return { tree: await readPyTree(root), scan: await triageRecordsIn(root) };
}

const forwarder = (name: string): string => `class ${name}:
    def __init__(self, x):
        self.x = x

    def a(self, v):
        return self.x.a(v)

    def b(self, v):
        return self.x.b(v)

    def c(self, v):
        return self.x.c(v)

    def d(self, v):
        return self.x.d(v)
`;

const real = (name: string): string => `class ${name}:
    def __init__(self, x):
        self.x = x
        self.cache = {}

    def a(self, v):
        if v in self.cache:
            return self.cache[v]
        out = sorted(self.x.items(v))
        self.cache[v] = out
        return out

    def b(self, v):
        return len(self.a(v))
`;

const deep = `class Wrap:
    def __init__(self, x):
        self.x = x
        self.cache = {}

    def a(self, v):
        if v in self.cache:
            return self.cache[v]
        out = self._load(v)
        self.cache[v] = out
        return out

    def _load(self, v):
        total = 0
        for item in self.x.items(v):
            if item.ok:
                total += item.size
            else:
                total -= 1
        return total

    def b(self, v):
        rows = []
        for item in self.x.items(v):
            if item.ok:
                rows.append(item.name)
        return sorted(rows)
`;

async function runOf(withLatestScan: boolean, latestWrap = deep): Promise<RepoRun> {
	const pin = await side({ "pkg/w.py": forwarder("Wrap"), "pkg/r.py": real("Real") });
	const latest = await side({ "pkg/w.py": latestWrap, "pkg/r.py": real("Real") });
	return evaluateRepo(
		{
			id: "r@3m",
			meta: { repo: "r", window: "3m", cohort: "manifest", latestDate: "2026-06-01" },
			scope: "",
			remote: "",
			pin: "a",
			pinDate: "2026-01-01",
			latestSha: "b",
			pinTree: new Map([...pin.tree].map(([k, v]) => [k.replace("pkg/", ""), v])),
			latestTree: new Map([...latest.tree].map(([k, v]) => [k.replace("pkg/", ""), v])),
			scan: {
				shallow: pin.scan.shallow.map((r) => ({ ...r, path: r.path.replace("pkg/", "") })),
				density: [],
			},
			...(withLatestScan
				? {
						latestScan: {
							shallow: latest.scan.shallow.map((r) => ({ ...r, path: r.path.replace("pkg/", "") })),
							density: [],
						},
					}
				: {}),
		},
		{ seed: "s", deepen: null, workDir: tmpdir() },
	);
}

describe("design-fixed report", () => {
	test("categorises matched units and renders the section with counts", async () => {
		const run = await runOf(true);
		expect(run.matching.matched).toHaveLength(1);
		const categories = [...run.outcomes.values()].map((o) => o.design?.category);
		expect(categories.sort()).toEqual(["fixed", "unchanged"]);
		const text = renderDesignFixed([run], buildPooled([run]));
		expect(text).toContain("## Design-fixed outcome");
		expect(text).toContain("defined post hoc");
		expect(text).toContain("independent: one case per file, one control each (PRIMARY)");
		expect(text).toContain("| independent | flagged | 1 | 1 | 0 | 0 | 0 | 0 | 0 |");
		expect(text).toContain("Ambiguous: 0 of 2 independent units");
		expect(
			renderPooledSurvival([run], { seed: "s", generated: "2026-01-01", failures: [] }),
		).toContain("## Design-fixed outcome");
		expect(designPackets([run])).toBe("");
	});

	test("skips the outcome when the latest tree was not scanned", async () => {
		const run = await runOf(false);
		expect([...run.outcomes.values()].every((o) => o.design === undefined)).toBe(true);
		const text = renderDesignFixed([run], buildPooled([run]));
		expect(text).toContain("0/0 = n/a");
	});

	test("renders ambiguous rows and writes a packet for each ambiguous matched unit", async () => {
		const run = await runOf(true, "class Wrap(Base):\n    def a(self):\n        return 1\n");
		const categories = [...run.outcomes.values()].map((o) => o.design?.category);
		expect(categories.sort()).toEqual(["ambiguous", "unchanged"]);
		const text = renderDesignFixed([run], buildPooled([run]));
		expect(text).toContain("| independent | flagged | 1 | 0 | 0 | 0 | 0 | 0 | 1 |");
		expect(text).toContain("Ambiguous: 1 of 2 independent units and 1 of 2 pooled units");
		expect(text).toContain("independent, ambiguous pairs dropped");
		expect(text).toContain("independent, ambiguous counted as fixed");
		const lines = designPackets([run]).trim().split("\n");
		expect(lines).toHaveLength(1);
		const packet = JSON.parse(lines[0] ?? "{}");
		expect(packet.owner).toBe("Wrap");
		expect(packet.after.text).toContain("class Wrap(Base)");
	});

	test("states the status, the regression-to-the-mean caveat and no proof by sameness", async () => {
		const run = await runOf(true);
		const text = renderDesignFixed([run], buildPooled([run]), "seed-x");
		expect(text).toContain("not independently verifiable from the history");
		expect(text).toContain("not pre-registered");
		expect(text).not.toContain("Pre-registration status");
		expect(text).toContain("**Regression to the mean.**");
		expect(text).toContain("symmetric in form, not in effect");
		expect(text).not.toContain("so a control that improves by the same margin counts too");
		expect(text).toContain("seed `seed-x`");
		expect(text).toContain("Directional net (fixed minus worsened)");
		expect(text).toContain("net +1 of 1");
		expect(text).toContain("Interpretation:");
		expect(text).toContain("uninformative, not evidence of no effect");
	});
});

describe("interpretation", () => {
	const slice = (b: number, c: number, detectable: number | null) => {
		const base = analyseSlice("x", [], new Map());
		return {
			...base,
			odds: { ...base.odds, caseOnly: b, controlOnly: c },
			minimumDetectableRate: detectable,
		};
	};

	test("calls few discordant pairs uninformative, never evidence of no effect", () => {
		expect(interpretation(slice(1, 2, 0.1))).toContain("fewer than 10 discordant pairs");
		expect(interpretation(slice(1, 2, 0.1))).toContain("uninformative, not evidence of no effect");
	});

	test("calls a high minimum detectable rate uninformative even with many pairs", () => {
		expect(interpretation(slice(8, 9, 0.6))).toContain("coarse minimum detectable rate");
		expect(interpretation(slice(8, 9, null))).toContain("uninformative");
	});

	test("reads the interval only with enough pairs and a fine detectable rate", () => {
		const text = interpretation(slice(8, 9, 0.2));
		expect(text).toContain("17 discordant pairs (b=8, c=9)");
		expect(text).toContain("regression-to-the-mean caveat");
		expect(text).not.toContain("uninformative");
	});
});

describe("baselineMatched", () => {
	test("keeps the pair whose control is in the worst quartile and is deterministic", async () => {
		const run = await runOf(true);
		const pair = run.matching.matched[0];
		expect(pair).toBeDefined();
		const matched = run.matching.matched;
		const first = baselineMatched([run], matched, matched, "s");
		const again = baselineMatched([run], matched, matched, "s");
		expect(first).toEqual(again);
		expect(first.fallback).toHaveLength(1);
		expect(first.fallback[0]?.controls).toHaveLength(1);
		for (const m of first.strict) expect(matched).toContain(m);
	});

	test("drops pairs whose control has no pin metric", async () => {
		const run = await runOf(true);
		const bare = { ...run, pinBadness: new Map<string, number>() };
		const out = baselineMatched([bare], run.matching.matched, run.matching.matched, "s");
		expect(out.strict).toHaveLength(0);
		expect(out.fallback).toHaveLength(0);
	});
});

describe("baselineMatched on several units", () => {
	const unit = (n: string, band: "flag" | "exempt"): Unit => ({
		repository: "r@3m",
		kind: "shallow-module",
		path: `${n}.py`,
		owner: n,
		band,
		sloc: 10,
		handlerModule: false,
	});

	test("keeps pairs with a worst-quartile control and picks the control nearest the flag boundary", async () => {
		const base = await runOf(true);
		const exempt = ["a", "b", "c", "d", "e", "f", "g", "h"].map((n) => unit(n, "exempt"));
		const cases = [unit("x", "flag"), unit("y", "flag")];
		const badness = new Map<string, number>([
			...exempt.map((u, i): [string, number] => [unitId(u), i + 1]),
			[unitId(cases[0] as Unit), 6],
			[unitId(cases[1] as Unit), 9],
		]);
		const run: RepoRun = { ...base, units: [...cases, ...exempt], pinBadness: badness };
		const [a, b, c, d, e, f, g, h] = exempt as [Unit, Unit, Unit, Unit, Unit, Unit, Unit, Unit];
		const [x, y] = cases as [Unit, Unit];
		const all = [
			{ unit: x, controls: [a, h, e] },
			{ unit: y, controls: [b, c, d] },
		];
		const independent = [
			{ unit: x, controls: [h] },
			{ unit: y, controls: [b] },
		];
		const out = baselineMatched([run], independent, all, "s");
		// Worst quartile of badness 1..8 starts at the 6th ranked value: h (8) qualifies, b (2) not.
		expect(out.strict.map((m) => unitId(m.unit))).toEqual([unitId(x)]);
		// The healthiest flagged unit has badness 6, so e (5) is nearest for x; d (4) for y.
		expect(out.fallback.map((m) => unitId(m.controls[0] as Unit))).toEqual([unitId(e), unitId(d)]);
		expect(f).toBeDefined();
		expect(g).toBeDefined();
	});
});

describe("baselineMatched strictness", () => {
	const unit = (n: string, band: "flag" | "exempt"): Unit => ({
		repository: "r@3m",
		kind: "shallow-module",
		path: `${n}.py`,
		owner: n,
		band,
		sloc: 10,
		handlerModule: false,
	});
	const build = async (exemptBadness: number[]) => {
		const base = await runOf(true);
		const exempt = exemptBadness.map((_, i) => unit(`e${i}`, "exempt"));
		const flagged = unit("x", "flag");
		const badness = new Map<string, number>([
			...exempt.map((u, i): [string, number] => [unitId(u), exemptBadness[i] ?? 0]),
			[unitId(flagged), 5],
		]);
		const run: RepoRun = { ...base, units: [flagged, ...exempt], pinBadness: badness };
		const top = exempt.reduce((a, u) =>
			(badness.get(unitId(u)) ?? 0) >= (badness.get(unitId(a)) ?? 0) ? u : a,
		);
		const pairs = [{ unit: flagged, controls: [top] }];
		return baselineMatched([run], pairs, pairs, "s");
	};

	test("drops a pair from a group too small to define a worst quartile and counts it", async () => {
		const out = await build([1, 2, 3]);
		expect(out.strict).toHaveLength(0);
		expect(out.droppedBySmallGroup).toBe(1);
	});

	test("drops a control that only ties the cutoff and counts it", async () => {
		const out = await build([4, 4, 4, 4]);
		expect(out.strict).toHaveLength(0);
		expect(out.droppedByTies).toBe(1);
	});

	test("keeps a control strictly above the cutoff in a large enough group", async () => {
		const out = await build([1, 2, 3, 9]);
		expect(out.strict).toHaveLength(1);
		expect(out.droppedBySmallGroup + out.droppedByTies).toBe(0);
	});
});
