import { describe, expect, test } from "bun:test";
import type { LabelFile } from "./gold-sampling.ts";
import { applyJury, cohenKappa, fleissKappa, juryVote } from "./model-jury.ts";

describe("juryVote", () => {
	test("takes a strict majority and calls any split unsure", () => {
		expect(juryVote(["yes", "yes", "no"])).toBe("yes");
		expect(juryVote(["yes", "no", "unsure"])).toBe("unsure");
		expect(juryVote(["yes", "no"])).toBe("unsure");
		expect(juryVote([])).toBe("unsure");
	});
});

describe("kappa", () => {
	test("is 1 for perfect agreement and about 0 for chance-level agreement", () => {
		expect(cohenKappa(["yes", "no", "yes", "no"], ["yes", "no", "yes", "no"])).toBe(1);
		expect(cohenKappa(["yes", "yes", "no", "no"], ["yes", "no", "yes", "no"])).toBeCloseTo(0, 5);
	});
	test("is null when both raters always give one label", () => {
		expect(cohenKappa(["yes", "yes"], ["yes", "yes"])).toBeNull();
	});
	test("rejects mismatched raters", () => {
		expect(() => cohenKappa(["yes"], [])).toThrow();
		expect(() => fleissKappa([])).toThrow();
		expect(() => fleissKappa([["yes"]])).toThrow();
	});
	test("fleiss matches a hand-computed case", () => {
		const k = fleissKappa([
			["yes", "yes", "yes"],
			["no", "no", "no"],
			["yes", "yes", "no"],
			["no", "no", "yes"],
		]);
		expect(k).toBeCloseTo(0.3333, 3);
	});
	test("fleiss is null when every label is the same", () => {
		expect(
			fleissKappa([
				["yes", "yes"],
				["yes", "yes"],
			]),
		).toBeNull();
	});
});

describe("applyJury", () => {
	const file = {
		version: 1,
		instructions: "i",
		items: ["a", "b"].map((c) => ({
			blindId: c.repeat(16),
			kind: "aposd.shallow-module",
			question: "q",
			focus: "",
			repository: "r",
			path: "p",
			startLine: 1,
			endLine: 2,
			excerpt: "",
			label: null,
			note: "",
		})),
	} as LabelFile;
	const id = (c: string) => c.repeat(16);

	test("labels by majority and reports agreement", () => {
		const result = applyJury(file, {
			x: { [id("a")]: "yes", [id("b")]: "no" },
			y: { [id("a")]: "yes", [id("b")]: "yes" },
			z: { [id("a")]: "yes", [id("b")]: "no" },
		});
		expect(result.labels.items.map((i) => i.label)).toEqual(["yes", "no"]);
		expect(result.unanimous).toBe(1);
		expect(result.kappa).not.toBeNull();
		expect(Object.keys(result.pairwise)).toHaveLength(3);
	});
	test("requires every juror to label every item", () => {
		expect(() => applyJury(file, { x: { [id("a")]: "yes" } })).toThrow("did not label");
	});
});
