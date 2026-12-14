import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type CommitRecord,
	isFixed,
	type ReportMeta,
	renderCommitFixReport,
} from "./commit-fix-report.ts";
import type { CommitCategory, CommitFix } from "./commit-fix-types.ts";
import { compareRates } from "./survival-stats.ts";

const GOLDEN = join(import.meta.dir, "__golden__", "commit-fix-report.md");

let counter = 0;
function rec(
	source: CommitRecord["source"],
	category: CommitCategory,
	what: string[] = [],
): CommitRecord {
	counter++;
	const fix: CommitFix = {
		repository: counter % 2 === 0 ? "click" : "flask",
		hash: counter.toString(16).padStart(40, "0"),
		subject: `commit ${counter} | with a pipe`,
		category,
		kinds:
			category === "no-design-problem" || category === "ambiguous" ? [] : ["pass-through-method"],
		what,
		deltas: [],
		reason: `${category} reason`,
		packet: null,
	};
	return { source, fix, keyword: source === "keyword", structure: [], given: [] };
}

const records = (): CommitRecord[] => {
	counter = 0;
	return [
		...Array.from({ length: 4 }, () => rec("keyword", "pass-through-method", ["Inline Method"])),
		rec("keyword", "ambiguous"),
		...Array.from({ length: 5 }, () => rec("keyword", "no-design-problem")),
		rec("control", "pass-through-variable"),
		...Array.from({ length: 8 }, () => rec("control", "no-design-problem", ["Move File"])),
		rec("control", "ambiguous"),
		rec("structural", "pass-through-class", ["Inline Class"]),
		rec("structural", "no-design-problem"),
	];
};

const META: ReportMeta = {
	seed: "seed-1",
	generated: "2026-01-02",
	windowMonths: 24,
	quota: 5,
	tipsPinned: true,
	repos: [
		{
			repository: "click",
			eligible: 40,
			examined: 30,
			keyword: 6,
			control: 6,
			structural: 1,
			fallbacks: 1,
			unmatched: 0,
		},
		{
			repository: "flask",
			eligible: 10,
			examined: 10,
			keyword: 4,
			control: 4,
			structural: 1,
			fallbacks: 0,
			unmatched: 0,
		},
	],
	failures: [{ repository: "gone", message: "clone failed" }],
	actref: null,
};

describe("renderCommitFixReport", () => {
	test("matches the golden report", () => {
		const text = renderCommitFixReport(records(), META);
		// Regenerate deliberately: UPDATE_GOLDEN=1 bun test src/research/commit-fix-report.test.ts
		if (process.env.UPDATE_GOLDEN === "1") writeFileSync(GOLDEN, text);
		expect(text).toBe(readFileSync(GOLDEN, "utf8"));
	});

	test("keeps the structural arm out of the keyword-versus-control comparison", () => {
		const text = renderCommitFixReport(records(), META);
		const section = text.slice(
			text.indexOf("## Keyword versus control"),
			text.indexOf("## Category counts"),
		);
		expect(section).toContain("4 of 10");
		expect(section).toContain("1 of 10");
		expect(section).not.toContain("structural arm");
		expect(text).toContain("## Structural arm: coverage check");
		expect(text).not.toContain("a keyword search would have missed");
	});

	test("counts mixed and the six kinds as fixed and ambiguous as not", () => {
		expect(isFixed(rec("keyword", "mixed"))).toBe(true);
		expect(isFixed(rec("keyword", "repeated-handler"))).toBe(true);
		expect(isFixed(rec("keyword", "ambiguous"))).toBe(false);
		expect(isFixed(rec("keyword", "no-design-problem"))).toBe(false);
	});

	test("says no comparison can be made when an arm is empty", () => {
		const text = renderCommitFixReport(
			records().filter((r) => r.source !== "control"),
			META,
		);
		expect(text).toContain("One arm is empty");
	});
});

describe("compareRates", () => {
	test("matches the known Fisher exact value and an interval that straddles zero", () => {
		const t = compareRates(4, 10, 1, 10);
		expect(t.pValue).toBeCloseTo(0.3034, 3);
		expect(t.difference?.low).toBeLessThan(0);
		expect(t.difference?.high).toBeGreaterThan(0.3);
	});

	test("is 1 for equal rates, tiny for a clean split and null-safe for an empty arm", () => {
		expect(compareRates(2, 10, 2, 10).pValue).toBe(1);
		expect(compareRates(10, 10, 0, 10).pValue).toBeLessThan(0.001);
		expect(compareRates(0, 0, 1, 5).difference).toBeNull();
	});
});
