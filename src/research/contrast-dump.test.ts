import { afterEach, describe, expect, test } from "bun:test";
import { injectedTrees, type Trees } from "./contrast.fixtures.ts";
import { blindId, candidateCounts, dumpContrasts, excerptOf, tagHeldout } from "./contrast-dump.ts";
import type { Item } from "./model-harness.ts";

let trees: Trees | null = null;
afterEach(async () => {
	await trees?.cleanup();
	trees = null;
});

describe("dumpContrasts", () => {
	test("writes both sides as separate items whose ids carry no side or pair", async () => {
		trees = await injectedTrees();
		const roots = { preparedRoot: trees.root, latestRoot: trees.root };
		const dump = await dumpContrasts([trees.contrast], roots, "seed");
		expect(dump.blind).toHaveLength(2);
		for (const item of dump.blind) {
			expect(Object.keys(item).sort()).toEqual(["excerpt", "id", "kind", "question"]);
			expect(item.id).toMatch(/^[0-9a-f]{16}$/);
			expect(item.excerpt).toContain("--- file-");
			expect(item.excerpt).not.toContain(trees.file);
		}
		const sides = dump.key.map((k) => [k.side, k.pairId, k.source, k.repo, k.kind]);
		expect(sides.sort()).toEqual([
			["clean", "pc-test", "history", "r", "exception-density"],
			["violation", "pc-test", "history", "r", "exception-density"],
		]);
		expect(dump.key.map((k) => k.id).sort()).toEqual(dump.blind.map((b) => b.id).sort());
		expect(blindId("seed", "pc-test", "clean")).toBe(
			dump.key.find((k) => k.side === "clean")?.id as string,
		);
	});

	test("is deterministic for a seed and shuffles differently for another", async () => {
		trees = await injectedTrees();
		const roots = { preparedRoot: trees.root, latestRoot: trees.root };
		const a = await dumpContrasts([trees.contrast], roots, "one");
		const b = await dumpContrasts([trees.contrast], roots, "one");
		const c = await dumpContrasts([trees.contrast], roots, "two");
		expect(a).toEqual(b);
		expect(a.blind.map((i) => i.id)).not.toEqual(c.blind.map((i) => i.id));
	});

	test("lists an unlocatable pair instead of dropping it silently", async () => {
		trees = await injectedTrees();
		const bad = { ...trees.contrast, clean: { ...trees.contrast.clean, path: "nope.py" } };
		const dump = await dumpContrasts(
			[bad],
			{ preparedRoot: trees.root, latestRoot: trees.root },
			"seed",
		);
		expect(dump.unlocatable).toEqual(["pc-test"]);
		expect(dump.blind).toEqual([]);
	});
});

describe("candidateCounts", () => {
	test("counts pairs per source and kind with how many are routed", async () => {
		trees = await injectedTrees();
		const flag = { ...trees.contrast, violation: { ...trees.contrast.violation, band: "flag" } };
		const held = { ...trees.contrast, heldout: true, source: "fixes" as const };
		expect(candidateCounts([trees.contrast, flag, held])).toEqual([
			{ source: "fixes", kind: "exception-density", heldout: true, pairs: 1, routed: 1 },
			{ source: "history", kind: "exception-density", heldout: false, pairs: 2, routed: 1 },
		]);
	});
});

describe("tagHeldout", () => {
	test("tags every contrast, fixes included, by its violation repository", async () => {
		trees = await injectedTrees();
		const fix = { ...trees.contrast, pairId: "fx-1", source: "fixes" as const, heldout: false };
		const other = { ...fix, pairId: "fx-2", violation: { ...fix.violation, repo: "open" } };
		const tagged = tagHeldout(
			[fix, other, { ...fix, pairId: "pc-3", heldout: true }],
			new Set(["r"]),
		);
		expect(tagged.map((c) => [c.pairId, c.heldout])).toEqual([
			["fx-1", true],
			["fx-2", false],
			["pc-3", true],
		]);
	});
});

describe("partial-view note", () => {
	const packet = (partial: { shown: number; total: number; unit: string } | null) =>
		({
			packets: { off: { partial, record: { excerpts: [{ file: "file-1", text: "x = 1" }] } } },
		}) as unknown as Item;

	test("is added to a partial excerpt only when asked, never to a whole one", () => {
		const some = packet({ shown: 2, total: 5, unit: "functions" });
		expect(excerptOf(some, false)).toBe("--- file-1\nx = 1");
		expect(excerptOf(some, true)).toBe("Showing 2 of 5 functions.\n--- file-1\nx = 1");
		expect(excerptOf(packet(null), true)).toBe("--- file-1\nx = 1");
	});

	test("leaves a dump of whole units unchanged when the option is on", async () => {
		trees = await injectedTrees();
		const roots = { preparedRoot: trees.root, latestRoot: trees.root };
		const plain = await dumpContrasts([trees.contrast], roots, "s");
		const noted = await dumpContrasts([trees.contrast], roots, "s", { partialNote: true });
		for (const item of noted.blind)
			if (!item.excerpt.startsWith("Showing"))
				expect(item.excerpt).toBe(plain.blind.find((b) => b.id === item.id)?.excerpt ?? "");
	});
});
