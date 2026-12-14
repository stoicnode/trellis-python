/** Exact and Wilson interval helpers for the survival test (research only; no scoring input). */

export interface Interval {
	low: number;
	high: number;
}

const Z95 = 1.959964;
const Z80 = 0.841621;

/** Wilson score interval for k of n; (0, 1) when there are no trials. */
export function wilson(k: number, n: number, z = Z95): Interval {
	if (n === 0) return { low: 0, high: 1 };
	const p = k / n;
	const denom = 1 + (z * z) / n;
	const centre = (p + (z * z) / (2 * n)) / denom;
	const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
	return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function logChoose(n: number, k: number): number {
	let sum = 0;
	for (let i = 1; i <= k; i++) sum += Math.log((n - k + i) / i);
	return sum;
}

/** P(X <= k) for X ~ Binomial(n, p). */
function binomialCdf(k: number, n: number, p: number): number {
	if (k < 0) return 0;
	if (k >= n) return 1;
	if (p <= 0) return 1;
	if (p >= 1) return 0;
	let total = 0;
	for (let i = 0; i <= k; i++)
		total += Math.exp(logChoose(n, i) + i * Math.log(p) + (n - i) * Math.log(1 - p));
	return Math.min(1, total);
}

function bisect(f: (p: number) => number, target: number, increasing: boolean): number {
	let low = 0;
	let high = 1;
	for (let i = 0; i < 80; i++) {
		const mid = (low + high) / 2;
		if (f(mid) < target === increasing) low = mid;
		else high = mid;
	}
	return (low + high) / 2;
}

/** Clopper-Pearson exact 95% interval for k of n. */
export function clopperPearson(k: number, n: number, alpha = 0.05): Interval {
	if (n === 0) return { low: 0, high: 1 };
	// P(X >= k | p) increases with p; P(X <= k | p) decreases with p.
	const low = k === 0 ? 0 : bisect((p) => 1 - binomialCdf(k - 1, n, p), alpha / 2, true);
	const high = k === n ? 1 : bisect((p) => binomialCdf(k, n, p), alpha / 2, false);
	return { low, high };
}

export interface ConditionalOdds {
	/** Pairs where only the case changed. */
	caseOnly: number;
	/** Pairs where only the control changed. */
	controlOnly: number;
	/** null when the control-only count is zero (ratio undefined or infinite). */
	oddsRatio: number | null;
	interval: { low: number; high: number | null } | null;
	/** Exact two-sided sign-test p over the discordant pairs. */
	pValue: number | null;
}

/** Conditional (McNemar-style) odds ratio from discordant pairs with an exact interval. */
export function conditionalOdds(caseOnly: number, controlOnly: number): ConditionalOdds {
	const n = caseOnly + controlOnly;
	if (n === 0) return { caseOnly, controlOnly, oddsRatio: null, interval: null, pValue: null };
	const ci = clopperPearson(caseOnly, n);
	const toOdds = (p: number): number | null => (p >= 1 ? null : p / (1 - p));
	const tail = Math.min(caseOnly, controlOnly);
	const pValue = Math.min(1, 2 * binomialCdf(tail, n, 0.5));
	return {
		caseOnly,
		controlOnly,
		oddsRatio: controlOnly === 0 ? null : caseOnly / controlOnly,
		interval: { low: toOdds(ci.low) ?? 0, high: toOdds(ci.high) },
		pValue,
	};
}

/**
 * Smallest case-arm rate (above `controlRate`) that a two-sample comparison with `n` units per arm
 * detects at 80% power and two-sided 5%; null when even a rate of 1 is not detectable.
 */
export function minimumDetectableRate(n: number, controlRate: number): number | null {
	if (n === 0) return null;
	const q0 = 1 - controlRate;
	for (let p1 = controlRate + 0.001; p1 <= 1; p1 += 0.001) {
		const pbar = (controlRate + p1) / 2;
		const need =
			(Z95 * Math.sqrt(2 * pbar * (1 - pbar)) +
				Z80 * Math.sqrt(controlRate * q0 + p1 * (1 - p1))) **
				2 /
			(p1 - controlRate) ** 2;
		if (n >= need) return p1;
	}
	return null;
}

export interface TwoByTwo {
	rate1: number | null;
	rate2: number | null;
	/** Fisher's exact two-sided p (sum of tables no more likely than the observed one). */
	pValue: number;
	/** Newcombe-Wilson 95% interval of rate1 minus rate2; null when an arm is empty. */
	difference: Interval | null;
}

/** Fisher's exact test of k1/n1 against k2/n2, with the rate difference and its Newcombe interval. */
export function compareRates(k1: number, n1: number, k2: number, n2: number): TwoByTwo {
	const successes = k1 + k2;
	const logTable = (x: number): number =>
		logChoose(n1, x) + logChoose(n2, successes - x) - logChoose(n1 + n2, successes);
	const observed = logTable(k1);
	let pValue = 0;
	if (n1 + n2 > 0)
		for (let x = Math.max(0, successes - n2); x <= Math.min(successes, n1); x++) {
			const here = logTable(x);
			if (here <= observed + 1e-9) pValue += Math.exp(here);
		}
	if (n1 === 0 || n2 === 0)
		return {
			rate1: n1 === 0 ? null : k1 / n1,
			rate2: n2 === 0 ? null : k2 / n2,
			pValue: 1,
			difference: null,
		};
	const [p1, p2] = [k1 / n1, k2 / n2];
	const [a, b] = [wilson(k1, n1), wilson(k2, n2)];
	return {
		rate1: p1,
		rate2: p2,
		pValue: Math.min(1, pValue),
		difference: {
			low: p1 - p2 - Math.sqrt((p1 - a.low) ** 2 + (b.high - p2) ** 2),
			high: p1 - p2 + Math.sqrt((a.high - p1) ** 2 + (p2 - b.low) ** 2),
		},
	};
}
