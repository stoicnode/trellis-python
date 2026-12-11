/**
 * Precision, recall, Wilson intervals, the held-out gate and a threshold sweep over
 * labelled gold-set items (research only; nothing here feeds scoring).
 */
import type { KeyFile, LabelFile } from "./gold-sampling.ts";

export interface Interval {
	low: number;
	high: number;
}

const Z95 = 1.959964;

/** Wilson score interval for `successes` of `n`; [0,1] when n is 0. */
export function wilson(successes: number, n: number, z = Z95): Interval {
	if (n === 0) return { low: 0, high: 1 };
	const p = successes / n;
	const z2 = z * z;
	const denominator = 1 + z2 / n;
	const centre = (p + z2 / (2 * n)) / denominator;
	const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
	return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

export interface LabelledItem {
	blindId: string;
	kind: string;
	flagged: boolean;
	holdout: boolean;
	/** True when the labeller said the finding is correct; null for "unsure" or unlabelled. */
	correct: boolean | null;
}

/** Join the filled label file to the key; unlabelled and "unsure" items carry `correct: null`. */
export function joinLabels(labels: LabelFile, key: KeyFile): LabelledItem[] {
	const byId = new Map(labels.items.map((item) => [item.blindId, item]));
	return key.items.map((entry) => {
		const label = byId.get(entry.blindId)?.label ?? null;
		return {
			blindId: entry.blindId,
			kind: entry.kind,
			flagged: entry.flagged,
			holdout: entry.holdout,
			correct: label === "yes" ? true : label === "no" ? false : null,
		};
	});
}

export interface KindStats {
	kind: string;
	/** Of flagged items that were labelled, the share that were correct. */
	precision: { value: number | null; interval: Interval; n: number };
	/**
	 * Of items labelled correct (flagged or not), the share Trellis flagged. Unflagged items
	 * are a matched sample, so this is a sample recall, not a corpus recall.
	 */
	recall: { value: number | null; interval: Interval; n: number };
	unsure: number;
}

function ratio(successes: number, n: number) {
	return { value: n === 0 ? null : successes / n, interval: wilson(successes, n), n };
}

export function kindStats(items: readonly LabelledItem[], kind: string): KindStats {
	const mine = items.filter((i) => i.kind === kind);
	const labelled = mine.filter((i) => i.correct !== null);
	const flagged = labelled.filter((i) => i.flagged);
	const positives = labelled.filter((i) => i.correct === true);
	return {
		kind,
		precision: ratio(flagged.filter((i) => i.correct).length, flagged.length),
		recall: ratio(positives.filter((i) => i.flagged).length, positives.length),
		unsure: mine.length - labelled.length,
	};
}

/** The held-out bar: `bar` (default 26/30) of the correct items, scaled to the slice size, rounded up. */
export function gateRequired(n: number, bar = 26 / 30): number {
	return Math.ceil(n * bar - 1e-9);
}

export interface GateResult {
	kind: string;
	n: number;
	correct: number;
	required: number;
	passes: boolean;
}

/** Held-out flagged items only: does the rule clear the proportional bar? */
export function heldOutGate(items: readonly LabelledItem[], kind: string): GateResult {
	const held = items.filter((i) => i.kind === kind && i.flagged && i.holdout && i.correct !== null);
	const correct = held.filter((i) => i.correct).length;
	const required = gateRequired(held.length);
	return {
		kind,
		n: held.length,
		correct,
		required,
		passes: held.length > 0 && correct >= required,
	};
}

export interface SweepPoint {
	threshold: number;
	flagged: number;
	truePositives: number;
	precision: number | null;
	recall: number | null;
}

/**
 * Sweep a numeric score over labelled items: at each distinct score used as a cut, item is
 * flagged when score >= cut. `score` must be higher for stronger evidence.
 */
export function thresholdSweep(
	items: ReadonlyArray<{ score: number; correct: boolean }>,
): SweepPoint[] {
	const cuts = [...new Set(items.map((i) => i.score))].sort((a, b) => a - b);
	const positives = items.filter((i) => i.correct).length;
	return cuts.map((threshold) => {
		const flagged = items.filter((i) => i.score >= threshold);
		const truePositives = flagged.filter((i) => i.correct).length;
		return {
			threshold,
			flagged: flagged.length,
			truePositives,
			precision: flagged.length === 0 ? null : truePositives / flagged.length,
			recall: positives === 0 ? null : truePositives / positives,
		};
	});
}
