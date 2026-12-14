import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { triageRecordsIn } from "./aposd-triage.ts";
import { designPackets, renderDesignFixed } from "./survival-design-report.ts";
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

async function runOf(withLatestScan: boolean): Promise<RepoRun> {
	const pin = await side({ "pkg/w.py": forwarder("Wrap"), "pkg/r.py": real("Real") });
	const latest = await side({ "pkg/w.py": deep, "pkg/r.py": real("Real") });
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
		expect([...run.outcomes.values()].every((o) => o.design === null)).toBe(true);
		const text = renderDesignFixed([run], buildPooled([run]));
		expect(text).toContain("0/0 = n/a");
	});
});
