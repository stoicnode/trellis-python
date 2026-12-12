/**
 * Model-jury labelling for the gold set (research only). A jury of models labels the
 * blinded label file; the result is "model-labelled", never human gold.
 */
import { LABEL_VALUES, type LabelFile } from "./gold-sampling.ts";

export type JuryLabel = (typeof LABEL_VALUES)[number];

/** Majority label across jurors; no strict majority (any split) is "unsure". */
export function juryVote(votes: readonly JuryLabel[]): JuryLabel {
	if (votes.length === 0) return "unsure";
	for (const value of LABEL_VALUES)
		if (votes.filter((v) => v === value).length > votes.length / 2) return value;
	return "unsure";
}

/** Cohen's kappa for two raters over the same items; null when chance agreement is 1. */
export function cohenKappa(a: readonly JuryLabel[], b: readonly JuryLabel[]): number | null {
	if (a.length !== b.length || a.length === 0) throw new Error("raters must label the same items");
	const n = a.length;
	const observed = a.filter((v, i) => v === b[i]).length / n;
	const expected = LABEL_VALUES.reduce(
		(sum, value) =>
			sum + (a.filter((v) => v === value).length / n) * (b.filter((v) => v === value).length / n),
		0,
	);
	return expected === 1 ? null : (observed - expected) / (1 - expected);
}

/** Fleiss' kappa; `ratings[i]` holds every rater's label for item i (equal rater counts). */
export function fleissKappa(ratings: ReadonlyArray<readonly JuryLabel[]>): number | null {
	const first = ratings[0];
	if (first === undefined) throw new Error("no items");
	const raters = first.length;
	if (raters < 2 || ratings.some((r) => r.length !== raters))
		throw new Error("need the same number (at least 2) of raters on every item");
	const n = ratings.length;
	const share = LABEL_VALUES.map(
		(value) => ratings.reduce((s, r) => s + r.filter((v) => v === value).length, 0) / (n * raters),
	);
	const agreement =
		ratings.reduce((sum, r) => {
			const pairs = LABEL_VALUES.reduce((s, value) => {
				const c = r.filter((v) => v === value).length;
				return s + c * (c - 1);
			}, 0);
			return sum + pairs / (raters * (raters - 1));
		}, 0) / n;
	const chance = share.reduce((s, p) => s + p * p, 0);
	return chance === 1 ? null : (agreement - chance) / (1 - chance);
}

/**
 * Apply per-juror label maps (blindId to label) to a label file. Every juror must label
 * every item. Returns the labelled file plus how often the jury agreed unanimously.
 */
export function applyJury(
	file: LabelFile,
	jurors: Readonly<Record<string, Readonly<Record<string, JuryLabel>>>>,
): {
	labels: LabelFile;
	unanimous: number;
	kappa: number | null;
	pairwise: Record<string, number | null>;
} {
	const names = Object.keys(jurors).sort();
	const get = (name: string, id: string): JuryLabel => {
		const label = jurors[name]?.[id];
		if (label === undefined) throw new Error(`juror ${name} did not label ${id}`);
		return label;
	};
	const rows = file.items.map((item) => names.map((name) => get(name, item.blindId)));
	const pairwise: Record<string, number | null> = {};
	for (const [i, x] of names.entries())
		for (const y of names.slice(i + 1))
			pairwise[`${x}|${y}`] = cohenKappa(
				rows.map((r) => r[i] ?? "unsure"),
				rows.map((r) => r[names.indexOf(y)] ?? "unsure"),
			);
	return {
		labels: {
			...file,
			items: file.items.map((item, i) => ({
				...item,
				label: juryVote(rows[i] ?? []),
				note: `model jury (${names.join(", ")}); not human gold`,
			})),
		},
		unanimous: rows.filter((r) => new Set(r).size === 1).length,
		kappa: names.length >= 2 ? fleissKappa(rows) : null,
		pairwise,
	};
}
