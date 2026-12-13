/** Small statistics shared by the harness metrics (research only). */
import { type Interval, wilson } from "./gold-metrics.ts";
import type { ItemMeta, Verdict } from "./model-harness.ts";

export interface Rate {
	value: number | null;
	n: number;
	interval: Interval;
}

export const rate = (successes: number, n: number): Rate => ({
	value: n === 0 ? null : successes / n,
	n,
	interval: wilson(successes, n),
});

/** Strict majority of the runs' verdicts, else `uncertain`. */
export function majority(verdicts: readonly Verdict[]): Verdict {
	for (const value of ["supports", "contradicts"] as const)
		if (verdicts.filter((v) => v === value).length > verdicts.length / 2) return value;
	return "uncertain";
}

export const modalShare = (verdicts: readonly Verdict[]): number =>
	Math.max(
		...(["supports", "contradicts", "uncertain"] as const).map(
			(value) => verdicts.filter((v) => v === value).length,
		),
	) / verdicts.length;

export const SCORE: Record<Verdict, number> = { supports: 1, uncertain: 0.5, contradicts: 0 };
export const RANK: Record<Verdict, number> = { supports: 2, uncertain: 1, contradicts: 0 };
export const mean = (values: readonly number[]): number =>
	values.reduce((sum, v) => sum + v, 0) / values.length;
export const sd = (values: readonly number[]): number => {
	const m = mean(values);
	return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
};

/** Two-sided exact sign test p-value for `right` of `right + wrong` non-tied pairs. */
export function signTest(right: number, wrong: number): number | null {
	const n = right + wrong;
	if (n === 0) return null;
	const k = Math.min(right, wrong);
	let tail = 0;
	let term = 0.5 ** n;
	for (let i = 0; i <= k; i += 1) {
		tail += term;
		term = (term * (n - i)) / (i + 1);
	}
	return Math.min(1, 2 * tail);
}

/** An asked item with its answers; `none` when no run answered it (failure or cap stop). */
export interface Judged {
	meta: ItemMeta;
	verdicts: Verdict[];
	problems: number[];
	scores: number[];
	vote: Verdict | "none";
	truncated: boolean;
	/** Answered in every one of the record's runs. */
	complete: boolean;
}
