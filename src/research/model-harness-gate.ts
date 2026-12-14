/** The ship gate over harness metrics (research only): a computed report verdict, never applied. */
import type { Metrics } from "./model-harness-metrics.ts";

export const SHIP_GATE = {
	pairsRight: 0.7,
	unanimous: 0.8,
	unsure: 0.3,
	/** Independent routed contrasts needed before the direction means anything. */
	minIndependentPairs: 8,
} as const;

export interface GateRow {
	kind: string;
	verdict: "keep" | "revert" | "insufficient-data";
	reasons: string[];
}

export const pct = (value: number | null): string =>
	value === null ? "n/a" : `${(value * 100).toFixed(0)}%`;

const GATE_KINDS = ["shallow-module", "exception-density"] as const;

/** Why this record cannot decide anything, whatever its numbers say. */
function recordBlockers(metrics: Metrics): string[] {
	const { provenance, spend } = metrics;
	const out: string[] = [];
	if (provenance.juror !== "jev")
		out.push(`juror ${provenance.juror} is not the Jev model: it never gets the Jev verdict`);
	if (provenance.arm !== "force-all")
		out.push("the triage arm never asked the clean twins: run force-all");
	if (provenance.preamble !== "off") out.push("the gate is evaluated on preamble-off records");
	if (spend.skippedByCap > 0) out.push(`${spend.skippedByCap} asks skipped by the spend cap`);
	if (spend.failures > 0) out.push(`${spend.failures} failed requests`);
	if (metrics.abort !== null) out.push("the run aborted early");
	return out;
}

type Routed = Metrics["groups"][number]["routed"];

/** Missing data for a routed population: nothing here says anything about direction yet. */
function dataGaps(routed: Routed): string[] {
	const { direction, stability, accuracy } = routed;
	const gaps: string[] = [];
	if (stability.incomplete > 0 || accuracy.noAnswer > 0)
		gaps.push(`${accuracy.noAnswer + stability.incomplete} routed items lack k answered runs`);
	if (direction.independent < SHIP_GATE.minIndependentPairs)
		gaps.push(
			`${direction.independent} independent routed contrasts (need >= ${SHIP_GATE.minIndependentPairs}; ${direction.confounded} shape-confounded left out)`,
		);
	if (stability.unanimous.value === null) gaps.push("stability not measurable (k < 2)");
	return gaps;
}

/** Thresholds missed by a complete routed population. */
function misses(routed: Routed): string[] {
	const { direction, stability, accuracy } = routed;
	const out: string[] = [];
	if ((direction.rightShare.value ?? 0) < SHIP_GATE.pairsRight)
		out.push(
			`direction right on ${pct(direction.rightShare.value)} of ${direction.independent} contrasts (need >= 70%)`,
		);
	if ((stability.unanimous.value ?? 0) < SHIP_GATE.unanimous)
		out.push(`stability ${pct(stability.unanimous.value)} at k/k (need >= 80%)`);
	if ((accuracy.unsure.value ?? 1) > SHIP_GATE.unsure)
		out.push(`unsure ${pct(accuracy.unsure.value)} (need <= 30%)`);
	return out;
}

/**
 * The ship gate per kind, on routed items of the devised and injected sources (preamble-off,
 * force-all, Jev only). Jev stays for a kind only if direction is right on at least 70% of at
 * least 8 independent routed contrasts (a right needs a mean `problem` gap or a verdict
 * difference), at least 80% of items agree on k of k runs, and at most 30% end unsure. Anything
 * short of complete data (a failure, a cap stop, an unanswered routed item, too few contrasts)
 * is `insufficient-data`, never `keep`. Otherwise the ask-jev rows revert to non-blocking.
 * `source` picks the population: `all` pools every source but routed-real, `real-contrast` is
 * the real-code contrasts alone.
 */
export function shipGate(metrics: Metrics, source = "all"): GateRow[] {
	const blockers = recordBlockers(metrics);
	return GATE_KINDS.map((kind) => {
		const routed = metrics.groups.find((g) => g.kind === kind && g.source === source)?.routed;
		const gaps = [
			...blockers,
			...(routed === undefined || routed.accuracy.items === 0
				? ["no routed items"]
				: dataGaps(routed)),
		];
		if (gaps.length > 0 || routed === undefined)
			return { kind, verdict: "insufficient-data", reasons: gaps };
		const reasons = misses(routed);
		return { kind, verdict: reasons.length > 0 ? "revert" : "keep", reasons };
	});
}

export interface Agreement {
	kind: string;
	off: number | null;
	on: number | null;
	agree: boolean;
}

/** Whether the preamble-off and preamble-on records call direction the same way per kind. */
export function preambleAgreement(off: Metrics, on: Metrics): Agreement[] {
	return GATE_KINDS.map((kind) => {
		const share = (m: Metrics): number | null =>
			m.groups.find((g) => g.kind === kind && g.source === "all")?.routed.direction.rightShare
				.value ?? null;
		const a = share(off);
		const b = share(on);
		const passes = (v: number | null): boolean => v !== null && v >= SHIP_GATE.pairsRight;
		return { kind, off: a, on: b, agree: passes(a) === passes(b) };
	});
}
