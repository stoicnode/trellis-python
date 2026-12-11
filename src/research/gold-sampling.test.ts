import { describe, expect, test } from "bun:test";
import {
	GOLD_KINDS,
	type GoldCandidate,
	keyFileSchema,
	labelFileSchema,
	labelProgress,
	pickHoldout,
	sampleGoldSet,
} from "./gold-sampling.ts";

const repos = ["a", "b", "c", "d", "e", "f"];
const base = { repositories: repos };

function pool(perStratum: number): GoldCandidate[] {
	return GOLD_KINDS.flatMap((kind) =>
		[true, false].flatMap((flagged) =>
			Array.from({ length: perStratum }, (_, i) => ({
				id: `${kind}-${flagged}-${i}`,
				repository: repos[i % repos.length] ?? "a",
				kind,
				path: `p${i}.py`,
				startLine: i + 1,
				endLine: i + 5,
				flagged,
				focus: "",
				excerpt: "x = 1",
			})),
		),
	);
}

describe("pickHoldout", () => {
	test("returns a stable subset of the requested size", () => {
		expect(pickHoldout(repos, "s", 2)).toEqual(pickHoldout([...repos].reverse(), "s", 2));
		expect(pickHoldout(repos, "s", 2)).toHaveLength(2);
	});
	test("rejects counts above the repository count", () => {
		expect(() => pickHoldout(repos, "s", 7)).toThrow();
	});
});

describe("sampleGoldSet", () => {
	const options = {
		...base,
		seed: "seed",
		flaggedPerKind: 6,
		unflaggedPerKind: 6,
		holdoutCount: 2,
	};

	test("draws the requested counts with schema-valid outputs", () => {
		const { labels, key } = sampleGoldSet(pool(30), options);
		expect(labels.items).toHaveLength(GOLD_KINDS.length * 12);
		expect(labelFileSchema.parse(labels)).toEqual(labels);
		expect(keyFileSchema.parse(key)).toEqual(key);
		expect(key.shortfalls).toEqual([]);
	});

	test("is deterministic per seed and differs across seeds", () => {
		const a = sampleGoldSet(pool(30), options);
		expect(sampleGoldSet(pool(30), options)).toEqual(a);
		expect(
			sampleGoldSet(pool(30), { ...options, seed: "other" }).labels.items[0]?.blindId,
		).not.toBe(a.labels.items[0]?.blindId);
	});

	test("hides flagged status, holdout and the seed from the label file", () => {
		const text = JSON.stringify(sampleGoldSet(pool(30), options).labels);
		expect(text).not.toContain("flagged");
		expect(text).not.toContain("holdout");
		expect(text).not.toContain('"seed"');
	});

	test("rejects duplicate candidate ids", () => {
		const one = pool(3);
		expect(() => sampleGoldSet([...one, ...one], options)).toThrow("duplicate");
	});

	test("backfills a slice that cannot fill its quota", () => {
		const onlyTune = pool(30).filter((c) => !["a", "b"].includes(c.repository));
		const { labels, key } = sampleGoldSet(onlyTune, options);
		expect(labels.items.length).toBe(GOLD_KINDS.length * 12);
		expect(key.items.every((i) => !i.holdout || key.holdoutRepositories.length === 2)).toBe(true);
	});

	test("skips the unflagged draw for a kind with no flagged items", () => {
		const noAccessors = pool(30).filter(
			(c) => !(c.kind === "aposd.trivial-accessors" && c.flagged),
		);
		const { key } = sampleGoldSet(noAccessors, options);
		expect(key.items.some((i) => i.kind === "aposd.trivial-accessors")).toBe(false);
		expect(key.shortfalls.some((s) => s.note.startsWith("skipped"))).toBe(true);
	});
});

describe("labelProgress", () => {
	test("counts labelled items", () => {
		const { labels } = sampleGoldSet(pool(30), options());
		const first = labels.items[0];
		if (first) first.label = "yes";
		expect(labelProgress(labels)).toEqual({ total: labels.items.length, labelled: 1 });
	});
});

function options() {
	return { ...base, seed: "seed", flaggedPerKind: 2, unflaggedPerKind: 2, holdoutCount: 2 };
}
