import { describe, expect, test } from "bun:test";
import type { KeyFile, LabelFile } from "./gold-sampling.ts";
import { counts, scoreAgainstFrozen } from "./gold-score.ts";

const id = (c: string) => c.repeat(16);
const frozen = {
	version: 1,
	instructions: "i",
	items: ["a", "b", "c", "d", "e"].map((c, n) => ({
		blindId: id(c),
		kind: "aposd.shallow-module",
		question: "q",
		focus: "",
		repository: "r",
		path: "p",
		startLine: 1,
		endLine: 2,
		excerpt: "",
		label: (["yes", "no", "yes", "no", "unsure"] as const)[n] ?? null,
		note: "",
	})),
} as LabelFile;
const key = {
	version: 1,
	seed: "s",
	holdoutRepositories: [],
	pools: [],
	shortfalls: [],
	items: ["a", "b", "c", "d", "e"].map((c, n) => ({
		blindId: id(c),
		candidateId: `cand-${c}`,
		kind: "aposd.shallow-module",
		flagged: true,
		holdout: n === 3,
	})),
} as KeyFile;

describe("counts", () => {
	test("derives precision, recall and f1", () => {
		const c = counts(2, 2, 2, 4);
		expect([c.precision, c.recall, c.f1]).toEqual([0.5, 0.5, 0.5]);
	});
	test("has no ratios without data", () => {
		expect(counts(0, 0, 0, 0)).toMatchObject({ precision: null, recall: null, f1: null });
		expect(counts(0, 1, 1, 0).f1).toBeNull();
	});
});

describe("scoreAgainstFrozen", () => {
	test("splits tune and held-out and ignores unsure labels", () => {
		const { kinds } = scoreAgainstFrozen(frozen, key, new Set(["cand-a", "cand-b"]));
		const k = kinds[0];
		expect(k?.tune).toMatchObject({ tp: 1, fp: 1, fn: 1, tn: 0 });
		expect(k?.held).toMatchObject({ tp: 0, fp: 0, fn: 0, tn: 1 });
	});
});
