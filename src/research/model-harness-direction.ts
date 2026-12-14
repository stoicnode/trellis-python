/**
 * Contrast direction (research only): per contrast, mean score of the violation unit minus the
 * clean unit's; contrasts that share a unit are one independent contrast.
 */
import type { Pair } from "./model-harness.ts";
import { type Judged, mean, RANK, type Rate, rate, signTest } from "./model-harness-stats.ts";

export interface Direction {
	/** Contrasts considered (both units answered). */
	pairs: number;
	/** Independent contrasts: connected components of contrasts sharing a unit. */
	independent: number;
	/** Per independent contrast: majority outcome of its pairs. */
	right: number;
	wrong: number;
	tie: number;
	rightShare: Rate;
	signTestP: number | null;
	/** Pairs left out for showing different shares of their units (shape-confounded). */
	confounded: number;
	/** Pairs left out because a side had no answer. */
	unanswered: number;
}

type Outcome = "right" | "wrong" | "tie";

/** Right needs a mean-score gap of at least `minDelta`, or the votes to differ the right way. */
function outcomeOf(violation: Judged, clean: Judged, minDelta: number): Outcome {
	const delta = mean(violation.scores) - mean(clean.scores);
	if (Math.abs(delta) >= minDelta) return delta > 0 ? "right" : "wrong";
	if (violation.vote === "none" || clean.vote === "none") return "tie";
	const gap = RANK[violation.vote] - RANK[clean.vote];
	return gap > 0 ? "right" : gap < 0 ? "wrong" : "tie";
}

/** Connected components over contrast ids, as a map from id to its component's representative. */
export function components(pairs: readonly Pair[]): Map<string, string> {
	const parent = new Map<string, string>();
	const find = (id: string): string => {
		const up = parent.get(id) ?? id;
		if (up === id) return id;
		const root = find(up);
		parent.set(id, root);
		return root;
	};
	for (const pair of pairs) parent.set(find(pair.violation), find(pair.clean));
	// Contrasts of one cluster (the same violation file, or the same clean tip location) are not
	// independent of each other.
	for (const field of ["cluster", "cleanCluster"] as const) {
		const first = new Map<string, string>();
		for (const pair of pairs) {
			const key = pair[field];
			if (key === undefined) continue;
			const head = first.get(key);
			if (head === undefined) first.set(key, pair.violation);
			else parent.set(find(pair.violation), find(head));
		}
	}
	return new Map([...parent.keys()].map((id) => [id, find(id)]));
}

export interface DirectionOptions {
	minDelta: number;
	/** Count only contrasts whose violation side satisfies this. */
	only?: (violation: Judged) => boolean;
	excludeConfounded: boolean;
}

/** Outcomes of the usable contrasts, with the counts of those left out and why. */
function outcomesOf(
	pairs: readonly Pair[],
	judged: readonly Judged[],
	options: DirectionOptions,
): { used: { pair: Pair; outcome: Outcome }[]; confounded: number; unanswered: number } {
	const byId = new Map(judged.map((j) => [j.meta.id, j]));
	const used: { pair: Pair; outcome: Outcome }[] = [];
	let confounded = 0;
	let unanswered = 0;
	for (const pair of pairs) {
		const violation = byId.get(pair.violation);
		const clean = byId.get(pair.clean);
		if (violation === undefined || clean === undefined || options.only?.(violation) === false)
			continue;
		if (options.excludeConfounded && pair.shapeConfounded === true) confounded += 1;
		else if (violation.vote === "none" || clean.vote === "none") unanswered += 1;
		else used.push({ pair, outcome: outcomeOf(violation, clean, options.minDelta) });
	}
	return { used, confounded, unanswered };
}

/** One outcome per independent contrast: the majority of its pairs' outcomes, a split being a tie. */
function perComponent(used: readonly { pair: Pair; outcome: Outcome }[]): Outcome[] {
	const groups = components(used.map((u) => u.pair));
	const tally = new Map<string, Record<Outcome, number>>();
	for (const { pair, outcome } of used) {
		const key = groups.get(pair.violation) ?? pair.violation;
		const counts = tally.get(key) ?? { right: 0, wrong: 0, tie: 0 };
		counts[outcome] += 1;
		tally.set(key, counts);
	}
	return [...tally.values()].map((c) =>
		c.right > c.wrong ? "right" : c.wrong > c.right ? "wrong" : "tie",
	);
}

export function directionOf(
	pairs: readonly Pair[],
	judged: readonly Judged[],
	options: DirectionOptions,
): Direction {
	const { used, confounded, unanswered } = outcomesOf(pairs, judged, options);
	const outcomes = perComponent(used);
	const right = outcomes.filter((o) => o === "right").length;
	const wrong = outcomes.filter((o) => o === "wrong").length;
	return {
		pairs: used.length,
		independent: outcomes.length,
		right,
		wrong,
		tie: outcomes.length - right - wrong,
		rightShare: rate(right, outcomes.length),
		signTestP: signTest(right, wrong),
		confounded,
		unanswered,
	};
}
