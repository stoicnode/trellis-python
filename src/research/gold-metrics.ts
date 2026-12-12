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
	/** False until the labeller has answered (including "unsure"). */
	labelled: boolean;
	/** True when the labeller said the finding is correct; null for "unsure" or unlabelled. */
	correct: boolean | null;
}

/** Join the filled label file to the key; unlabelled and "unsure" items carry `correct: null`. */
export function joinLabels(labels: LabelFile, key: KeyFile): LabelledItem[] {
	const byId = new Map(labels.items.map((item) => [item.blindId, item]));
	if (byId.size !== key.items.length || key.items.some((e) => !byId.has(e.blindId)))
		throw new Error("label file and key file do not describe the same items");
	return key.items.map((entry) => {
		const label = byId.get(entry.blindId)?.label ?? null;
		return {
			blindId: entry.blindId,
			kind: entry.kind,
			flagged: entry.flagged,
			holdout: entry.holdout,
			labelled: label !== null,
			correct: label === "yes" ? true : label === "no" ? false : null,
		};
	});
}

export interface KindStats {
	kind: string;
	/** Of flagged items that were labelled yes or no, the share that were correct. */
	precision: { value: number | null; interval: Interval; n: number };
	/** Of unflagged items labelled yes or no, the share that were actually correct (missed cases). */
	unflaggedYes: { value: number | null; interval: Interval; n: number };
	/**
	 * Estimated recall over the candidate pools: flagged pool x precision against the missed
	 * cases in the unflagged pool x unflaggedYes. The interval combines both Wilson bounds.
	 */
	recall: { value: number | null; interval: Interval } | null;
	unsure: number;
}

function ratio(successes: number, n: number) {
	return { value: n === 0 ? null : successes / n, interval: wilson(successes, n), n };
}

function recallFrom(
	flaggedPool: number,
	unflaggedPool: number,
	p: Interval,
	q: Interval,
	pv: number,
	qv: number,
) {
	const f = (precision: number, missed: number) => {
		const tp = flaggedPool * precision;
		const fn = unflaggedPool * missed;
		return tp + fn === 0 ? 0 : tp / (tp + fn);
	};
	return { value: f(pv, qv), interval: { low: f(p.low, q.high), high: f(p.high, q.low) } };
}

export interface PoolSizes {
	flagged: number;
	unflagged: number;
}

export function kindStats(
	items: readonly LabelledItem[],
	kind: string,
	pools?: PoolSizes,
): KindStats {
	const mine = items.filter((i) => i.kind === kind);
	const answered = mine.filter((i) => i.correct !== null);
	const flagged = answered.filter((i) => i.flagged);
	const unflagged = answered.filter((i) => !i.flagged);
	const precision = ratio(flagged.filter((i) => i.correct).length, flagged.length);
	const unflaggedYes = ratio(unflagged.filter((i) => i.correct).length, unflagged.length);
	const pv = precision.value;
	const qv = unflaggedYes.value;
	return {
		kind,
		precision,
		unflaggedYes,
		recall:
			pools !== undefined && pv !== null && qv !== null
				? recallFrom(
						pools.flagged,
						pools.unflagged,
						precision.interval,
						unflaggedYes.interval,
						pv,
						qv,
					)
				: null,
		unsure: mine.length - answered.length,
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
	/** Held-out flagged items still without a label. */
	unlabelled: number;
	passes: boolean;
}

/** Smallest held-out flagged slice that can pass; below this the bar proves nothing. */
export const GATE_MIN_ITEMS = 5;

/**
 * Held-out flagged items: does the rule clear the proportional bar? "Unsure" counts as not
 * correct, and any unlabelled item fails the gate, so skipped items cannot help it pass.
 */
export function heldOutGate(items: readonly LabelledItem[], kind: string): GateResult {
	const held = items.filter((i) => i.kind === kind && i.flagged && i.holdout);
	const correct = held.filter((i) => i.correct === true).length;
	const unlabelled = held.filter((i) => !i.labelled).length;
	const required = gateRequired(held.length);
	return {
		kind,
		n: held.length,
		correct,
		required,
		unlabelled,
		passes: held.length >= GATE_MIN_ITEMS && unlabelled === 0 && correct >= required,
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
