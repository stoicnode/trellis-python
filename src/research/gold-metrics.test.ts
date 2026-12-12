import { describe, expect, test } from "bun:test";
import {
	gateRequired,
	heldOutGate,
	joinLabels,
	kindStats,
	type LabelledItem,
	thresholdSweep,
	wilson,
} from "./gold-metrics.ts";
import type { KeyFile, LabelFile } from "./gold-sampling.ts";

const item = (over: Partial<LabelledItem>): LabelledItem => ({
	blindId: "x",
	kind: "k",
	flagged: true,
	holdout: false,
	labelled: true,
	correct: true,
	...over,
});

describe("wilson", () => {
	test("matches a known interval", () => {
		const r = wilson(8, 10);
		expect(r.low).toBeCloseTo(0.4902, 3);
		expect(r.high).toBeCloseTo(0.9433, 3);
	});
	test("is vacuous for n of 0 and stays within [0,1]", () => {
		expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
		expect(wilson(10, 10).high).toBeCloseTo(1, 10);
		expect(wilson(0, 10).low).toBeCloseTo(0, 10);
	});
});

describe("kindStats", () => {
	test("computes precision and recall, ignoring unsure and other kinds", () => {
		const items = [
			item({ correct: true }),
			item({ correct: false }),
			item({ flagged: false, correct: true }),
			item({ flagged: false, correct: false }),
			item({ correct: null }),
			item({ kind: "other" }),
		];
		const s = kindStats(items, "k", { flagged: 10, unflagged: 10 });
		expect(s.precision.value).toBe(0.5);
		expect(s.unflaggedYes.value).toBe(0.5);
		expect(s.recall?.value).toBe(0.5);
		expect(s.unsure).toBe(1);
	});
	test("weights recall by pool sizes, not the sample quota", () => {
		const items = [item({ correct: true }), item({ flagged: false, correct: true })];
		expect(kindStats(items, "k", { flagged: 30, unflagged: 10 }).recall?.value).toBe(0.75);
		expect(kindStats(items, "k").recall).toBeNull();
	});
	test("reports null values with no data", () => {
		expect(kindStats([], "k").precision.value).toBeNull();
	});
});

describe("heldOutGate", () => {
	test("scales 26 of 30 proportionally and rounds up", () => {
		expect(gateRequired(30)).toBe(26);
		expect(gateRequired(10)).toBe(9);
		expect(gateRequired(23)).toBe(20);
	});
	test("passes and fails against the scaled bar", () => {
		const held = (n: number, ok: number) =>
			Array.from({ length: n }, (_, i) => item({ holdout: true, correct: i < ok }));
		expect(heldOutGate(held(10, 9), "k").passes).toBe(true);
		expect(heldOutGate(held(10, 8), "k").passes).toBe(false);
		expect(heldOutGate([], "k").passes).toBe(false);
	});
	test("cannot be passed with tiny slices, unsure or unlabelled items", () => {
		expect(heldOutGate([item({ holdout: true })], "k").passes).toBe(false);
		const unsure = [
			item({ holdout: true }),
			...Array.from({ length: 9 }, () => item({ holdout: true, correct: null })),
		];
		expect(heldOutGate(unsure, "k").passes).toBe(false);
		const skipped = Array.from({ length: 10 }, (_, i) =>
			item({ holdout: true, labelled: i < 9, correct: i < 9 ? true : null }),
		);
		const result = heldOutGate(skipped, "k");
		expect(result.unlabelled).toBe(1);
		expect(result.passes).toBe(false);
	});
});

describe("thresholdSweep", () => {
	test("trades precision for recall as the cut falls", () => {
		const points = thresholdSweep([
			{ score: 3, correct: true },
			{ score: 2, correct: true },
			{ score: 1, correct: false },
		]);
		expect(points.map((p) => p.precision)).toEqual([2 / 3, 1, 1]);
		expect(points.map((p) => p.recall)).toEqual([1, 1, 0.5]);
	});
	test("has no points for no items", () => {
		expect(thresholdSweep([])).toEqual([]);
	});
});

describe("joinLabels", () => {
	test("maps yes, no and missing labels", () => {
		const base = {
			question: "q",
			focus: "",
			repository: "r",
			path: "p",
			startLine: 1,
			endLine: 2,
			excerpt: "",
			note: "",
		};
		const labels = {
			version: 1,
			instructions: "i",
			items: [
				{ ...base, blindId: "a".repeat(16), kind: "aposd.shallow-module", label: "yes" },
				{ ...base, blindId: "b".repeat(16), kind: "aposd.shallow-module", label: "no" },
				{ ...base, blindId: "c".repeat(16), kind: "aposd.shallow-module", label: "unsure" },
			],
		} as LabelFile;
		const key = {
			version: 1,
			seed: "s",
			holdoutRepositories: [],
			shortfalls: [],
			pools: [],
			items: ["a", "b", "c"].map((c) => ({
				blindId: c.repeat(16),
				candidateId: c,
				kind: "aposd.shallow-module",
				flagged: true,
				holdout: false,
			})),
		} as KeyFile;
		expect(joinLabels(labels, key).map((i) => i.correct)).toEqual([true, false, null]);
		expect(() => joinLabels({ ...labels, items: labels.items.slice(1) }, key)).toThrow();
	});
});
