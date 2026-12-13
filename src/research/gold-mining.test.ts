import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	drawCapped,
	MINE_KINDS,
	type MineCandidate,
	mineKeyFileSchema,
	mineScope,
	sampleMined,
} from "./gold-mining.ts";
import { labelFileSchema } from "./gold-sampling.ts";

const repos = ["a", "b", "c", "d", "e", "f", "g", "h"];

function pool(perRepo: number): MineCandidate[] {
	return MINE_KINDS.flatMap((kind) =>
		(["suspect", "other"] as const).flatMap((stratum) =>
			repos.flatMap((repository) =>
				Array.from({ length: perRepo }, (_, i) => ({
					id: `${repository}:p${i}.py:${i + 1}:${kind}:${stratum}`,
					repository,
					kind,
					path: `p${i}.py`,
					startLine: i + 1,
					endLine: i + 9,
					stratum,
					excerpt: "x = 1",
				})),
			),
		),
	);
}

const options = { seed: "s", holdout: ["a", "b"] };

describe("sampleMined", () => {
	test("is deterministic per seed and differs across seeds", () => {
		const first = sampleMined(pool(10), options);
		expect(sampleMined(pool(10), options)).toEqual(first);
		expect(sampleMined(pool(10), { ...options, seed: "t" }).key.items).not.toEqual(first.key.items);
	});

	test("draws 40 suspect and 20 other per kind with at most 6 per repository", () => {
		const { key } = sampleMined(pool(10), options);
		for (const kind of MINE_KINDS)
			for (const [stratum, wanted] of [
				["suspect", 40],
				["other", 20],
			] as const) {
				const items = key.items.filter((i) => i.kind === kind && i.stratum === stratum);
				expect(items).toHaveLength(wanted);
				const perRepo = new Map<string, number>();
				for (const i of items) {
					const repo = i.candidateId.split(":")[0] ?? "";
					perRepo.set(repo, (perRepo.get(repo) ?? 0) + 1);
				}
				expect(Math.max(...perRepo.values())).toBeLessThanOrEqual(6);
			}
		expect(key.shortfalls).toEqual([]);
	});

	test("reports a shortfall when the cap starves the pool", () => {
		const { key } = sampleMined(
			pool(10).filter((c) => ["a", "b", "c"].includes(c.repository)),
			options,
		);
		expect(key.shortfalls.length).toBeGreaterThan(0);
		expect(
			key.items.filter((i) => i.stratum === "suspect" && i.kind === MINE_KINDS[0]),
		).toHaveLength(18);
	});

	test("label file hides stratum, flagged state and holdout", () => {
		const { labels, key } = sampleMined(pool(10), options);
		expect(labelFileSchema.parse(labels).items).toHaveLength(key.items.length);
		const text = JSON.stringify(labels);
		expect(text).not.toMatch(/suspect|stratum|holdout|flagged/);
		for (const item of labels.items) expect(item.label).toBeNull();
		expect(mineKeyFileSchema.parse(key).items.some((i) => i.holdout)).toBe(true);
		for (const item of key.items)
			expect(item.holdout).toBe(["a", "b"].includes(item.candidateId.split(":")[0] ?? ""));
	});

	test("rejects duplicate candidate ids", () => {
		const one = pool(1);
		expect(() => sampleMined([...one, ...one], options)).toThrow();
	});
});

describe("drawCapped", () => {
	test("never exceeds the cap or the wanted count", () => {
		const drawn = drawCapped(
			pool(10).filter((c) => c.kind === MINE_KINDS[0]),
			15,
			2,
			"s",
			"d",
		);
		expect(drawn).toHaveLength(15);
	});
});

const SHALLOW = `class Box:
    def __init__(self, a, b, c):
        self.a = a
        self.b = b
        self.c = c

    def get(self, key, default):
        return self.a

    def put(self, key, value, flag):
        self.b = value

    def drop(self, key, other):
        self.c = key

    def size(self, unit):
        return 1
`;

const TRYY = `def f():
    try:
        open("x")
    except Exception:
        pass

def g():
    try:
        int("1")
    except ValueError as e:
        raise RuntimeError("bad") from e
`;

describe("mineScope", () => {
	test("builds shallow-module and exception-density candidates with stable ids", async () => {
		const root = mkdtempSync(join(tmpdir(), "mine-"));
		try {
			mkdirSync(join(root, "pkg"));
			writeFileSync(join(root, "pkg", "box.py"), SHALLOW);
			writeFileSync(join(root, "pkg", "tries.py"), TRYY);
			const found = await mineScope("repo", root, "src");
			const shallow = found.filter((c) => c.kind === "aposd.shallow-module");
			expect(shallow.map((c) => c.id)).toEqual(["repo:src/pkg/box.py:1:aposd.shallow-module"]);
			expect(shallow[0]?.stratum).toBe("suspect");
			expect(shallow[0]?.excerpt.split("\n")[0]).toContain("public methods");
			const tries = found.filter((c) => c.kind === "aposd.exception-density");
			expect(tries.map((c) => c.id)).toEqual(["repo:src/pkg/tries.py:2:aposd.exception-density"]);
			expect(tries[0]?.excerpt).toContain("2 try statements; 1 broad handlers");
			expect(tries[0]?.stratum).toBe("suspect");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
