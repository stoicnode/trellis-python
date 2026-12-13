import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	bandMatches,
	bandRows,
	type DevisedEntry,
	formatBandTable,
} from "./aposd-devised-bands.ts";
import { triageRecordsIn } from "./aposd-triage.ts";
import { budgetRows, ROUTED_BUDGET, summarize } from "./aposd-triage-budget.ts";

const CORPUS = join(import.meta.dir, "../../corpus/aposd-devised");
const GOLDEN = join(import.meta.dir, "__golden__", "aposd-devised-bands.txt");

const entries = (): DevisedEntry[] =>
	JSON.parse(readFileSync(join(CORPUS, "labels.json"), "utf8")) as DevisedEntry[];

/**
 * Where the detector departs from the triage design's expectations. Each one is a finding about
 * the thresholds, recorded in docs/aposd-review.md, not something to tune away.
 */
const DIVERGENT = ["sm-p13", "sm-p15", "sm-p16", "ed-p02", "ed-p04"];

describe("devised corpus band table", () => {
	test("matches the golden table of expected versus actual bands", async () => {
		const table = `${formatBandTable(bandRows(entries(), await triageRecordsIn(CORPUS)))}\n`;
		// Regenerate deliberately: UPDATE_GOLDEN=1 bun test src/research/aposd-devised-bands.test.ts
		if (process.env.UPDATE_GOLDEN === "1") writeFileSync(GOLDEN, table);
		expect(table).toBe(readFileSync(GOLDEN, "utf8"));
	});

	test("diverges from the design's expectations on exactly the recorded ids", async () => {
		const rows = bandRows(entries(), await triageRecordsIn(CORPUS));
		expect(rows.filter((row) => !row.match).map((row) => row.id)).toEqual(DIVERGENT);
		const actual = Object.fromEntries(rows.map((row) => [row.id, row.actual]));
		expect(actual["sm-p16"]).toBe("exempt (no-band)");
		expect(actual["ed-p04"]).toBe("exempt (boundary-collapse)");
		expect(actual["ed-p02"]).toBe("needs-model:N1");
		expect(actual["ed-p06"]).toBe("exempt (no-handling)");
	});

	test("routes no devised negative to a model and flags none", async () => {
		const rows = bandRows(entries(), await triageRecordsIn(CORPUS));
		const negatives = rows.filter((row) => row.label === "negative");
		expect(negatives).toHaveLength(29);
		expect(negatives.filter((row) => !row.actual.startsWith("exempt"))).toEqual([]);
	});

	test("matches an expectation by band and band identifier", () => {
		expect(bandMatches("flag", "flag:R2")).toBe(true);
		expect(bandMatches("needs-model:M1", "needs-model:M1+M3")).toBe(true);
		expect(bandMatches("needs-model:M1", "needs-model:M2")).toBe(false);
		expect(bandMatches("exempt", "exempt (no-band)")).toBe(true);
		expect(bandMatches("exempt", "flag:S1")).toBe(false);
	});
});

describe("triage budget", () => {
	test("counts routed and flagged units per kind and band over the devised corpus", async () => {
		const summary = summarize(budgetRows("devised", await triageRecordsIn(CORPUS)));
		expect(Object.fromEntries(summary.byBand)).toEqual({
			"density flag R2": 4,
			"density flag R3": 1,
			"density flag R4": 1,
			"density needs-model N1": 5,
			"density needs-model N2": 2,
			"density needs-model N3": 1,
			"density needs-model N4": 1,
			"shallow flag S1": 6,
			"shallow needs-model M1": 6,
			"shallow needs-model M2": 2,
			"shallow needs-model M3": 1,
		});
		expect(summary.routed).toEqual({ shallow: 8, density: 7 });
		expect(summary.flagged).toEqual({ shallow: 6, density: 6 });
		expect(summary.total).toBe(15);
		expect(summary.total).toBeLessThanOrEqual(ROUTED_BUDGET);
		expect(summary.withinBudget).toBe(true);
	});

	test("reports a total over the budget as not within it", () => {
		const row = (n: number) => ({
			repository: "r",
			kind: "density" as const,
			band: "needs-model" as const,
			bands: "N1",
			path: `${n}.py`,
		});
		const rows = Array.from({ length: ROUTED_BUDGET + 1 }, (_, n) => row(n));
		expect(summarize(rows)).toMatchObject({ total: ROUTED_BUDGET + 1, withinBudget: false });
		expect(summarize(rows.slice(1))).toMatchObject({ total: ROUTED_BUDGET, withinBudget: true });
	});
});
