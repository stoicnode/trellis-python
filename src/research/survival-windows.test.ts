import { describe, expect, test } from "bun:test";
import type { Unit } from "./survival.ts";
import type { UnitOutcome } from "./survival-analysis.ts";
import { buildPooled } from "./survival-pooled.ts";
import {
	intervalReading,
	renderPooledSurvival,
	sliceCount,
	windowNamer,
} from "./survival-pooled-report.ts";
import type { RepoRun } from "./survival-run.ts";

function fakeRun(repo: string, window: string, flagged: boolean[], controls: boolean[]): RepoRun {
	const unit = (owner: string, band: Unit["band"]): Unit => ({
		repository: `${repo}@${window}`,
		kind: "shallow-module",
		path: `${owner}.py`,
		owner,
		band,
		sloc: 5,
		handlerModule: false,
	});
	const outcomes = new Map<string, UnitOutcome>();
	const id = (u: Unit) => `${u.repository}:${u.kind}:${u.path}:${u.owner}`;
	const matched = flagged.map((gone, i) => {
		const u = unit(`F${i}`, "flag");
		const c = unit(`C${i}`, "exempt");
		outcomes.set(id(u), {
			goneOrChanged: gone,
			outcome: gone ? "changed" : "unchanged",
			actRef: null,
		});
		const cg = controls[i] ?? false;
		outcomes.set(id(c), { goneOrChanged: cg, outcome: cg ? "changed" : "unchanged", actRef: null });
		return { unit: u, controls: [c] };
	});
	return {
		id: `${repo}@${window}`,
		meta: { repo, window, cohort: "manifest", latestDate: "2026-12-01T00:00:00Z" },
		input: {
			remote: "",
			pin: "a".repeat(40),
			pinDate: "2024-12-01T00:00:00Z",
			latestSha: "b".repeat(40),
			scope: "pkg",
		},
		excluded: null,
		units: [],
		matching: { matched, unmatched: [] },
		outcomes,
		pinBadness: new Map(),
		history: { available: false, reason: null, tip: null },
	};
}

describe("survival pooled analysis", () => {
	const runs = [
		fakeRun("x", "24m", [true, true, true], [false, false, true]),
		fakeRun("x", "3m", [true, false, false], [false, false, false]),
		fakeRun("y", "24m", [true, true, true], [true, true, true, true, true].slice(0, 3)),
	];

	test("pools windows, keeps one case per file and leaves repositories out", () => {
		const pooled = buildPooled(runs);
		expect(pooled.primary.cases.n).toBe(9);
		expect(pooled.clustered[0]?.cases.n).toBe(6);
		expect(pooled.leaveOneOut.map((l) => l.left)).toEqual(["x", "y"]);
		expect(pooled.windows.map((w) => w.label)).toContain("24m, all");
	});

	test("flags a control spike only with enough controls well above the other repositories", () => {
		const loud = fakeRun(
			"z",
			"24m",
			[true, true, true, true, true],
			[true, true, true, true, true],
		);
		const quiet = fakeRun("w", "24m", [false, false, false], [false, false, false]);
		const spikes = buildPooled([loud, quiet]).spikes;
		expect(spikes.find((s) => s.repo === "z")?.spike).toBe(true);
		expect(spikes.find((s) => s.repo === "w")?.spike).toBe(false);
	});

	test("renders the report with failures and exclusions", () => {
		const text = renderPooledSurvival(runs, {
			seed: "s",
			generated: "2026-01-01",
			failures: [{ repo: "q", step: "clone", class: "host-blocked", message: "403" }],
		});
		expect(text).toContain("## Mass-reformat detector");
		expect(text).toContain("q (clone): host-blocked: 403");
		expect(text).toContain("### Leave one repository out");
	});

	test("leads with the one independent estimate and labels the rest non-independent or exploratory", () => {
		const text = renderPooledSurvival(runs, { seed: "s", generated: "2026-01-01", failures: [] });
		const lead = text.indexOf("Independent estimate (the only one)");
		expect(lead).toBeGreaterThan(0);
		expect(lead).toBeLessThan(text.indexOf("Pooled over nested windows"));
		expect(text).toContain("not independent");
		expect(text).toContain("### Cohort split (EXPLORATORY, post-hoc)");
		expect(text).toContain("## Per window (EXPLORATORY, post-hoc)");
		expect(text).toContain("## Per repository (EXPLORATORY, post-hoc; windows pooled)");
		expect(text).toContain("corrects for none");
		expect(text).toContain("repositories were tested, but only 2 contribute matched cases");
		expect(text).toContain("24m (24.0-24.0 months before the tip)");
		expect(text).toContain("added after that result");
	});

	test("says which repository carries the pooled effect and never claims a bound of 1.00 excludes 1", () => {
		const lopsided = [
			fakeRun("a", "24m", Array(14).fill(true), Array(14).fill(false)),
			fakeRun("b", "24m", [true, false, true, false], [true, false, false, true]),
		];
		const text = renderPooledSurvival(lopsided, { seed: "s", generated: "d", failures: [] });
		expect(text).toContain("The pooled effect depends on single repositories: its lower bound is");
		expect(text).not.toContain("excludes 1");
		const pooled = buildPooled(lopsided).primary;
		const borderline = { ...pooled, odds: { ...pooled.odds, interval: { low: 1.004, high: 2 } } };
		expect(intervalReading(borderline)).toContain("prints as 1.00");
		expect(
			intervalReading({ ...pooled, odds: { ...pooled.odds, interval: { low: 1.2, high: 2 } } }),
		).toBe("the interval lies above 1");
		expect(
			intervalReading({ ...pooled, odds: { ...pooled.odds, interval: { low: 0.8, high: 2 } } }),
		).toBe("the interval includes 1");
		expect(intervalReading({ ...pooled, odds: { ...pooled.odds, interval: null } })).toContain(
			"no interval",
		);
		expect(sliceCount(buildPooled(lopsided))).toBeGreaterThan(8);
	});

	test("names a window by the span its pins actually sit before the tip", () => {
		const name = windowNamer(runs);
		expect(name("24m")).toBe("24m (24.0-24.0 months before the tip)");
		expect(name("never-run")).toBe("never-run");
		const unknown = {
			...(runs[0] as RepoRun),
			meta: { ...(runs[0] as RepoRun).meta, latestDate: null },
		};
		expect(windowNamer([unknown])("24m")).toBe("24m");
	});

	test("lists windows that repeated an earlier pin in the report", () => {
		const text = renderPooledSurvival(runs, {
			seed: "s",
			generated: "d",
			failures: [],
			deduped: [{ repo: "x", scope: "pkg", window: "12m", sameAs: "24m" }],
		});
		expect(text).toContain("- x (pkg) 12m = 24m");
	});
});
