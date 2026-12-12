/** Score a detector run (which candidate ids it flags) against frozen gold labels. Research only. */
import type { KeyFile, LabelFile } from "./gold-sampling.ts";

export interface Counts {
	tp: number;
	fp: number;
	fn: number;
	tn: number;
	precision: number | null;
	recall: number | null;
	f1: number | null;
}

export interface KindScore {
	kind: string;
	tune: Counts;
	held: Counts;
}

export function counts(tp: number, fp: number, fn: number, tn: number): Counts {
	const precision = tp + fp === 0 ? null : tp / (tp + fp);
	const recall = tp + fn === 0 ? null : tp / (tp + fn);
	const f1 =
		precision === null || recall === null || precision + recall === 0
			? null
			: (2 * precision * recall) / (precision + recall);
	return { tp, fp, fn, tn, precision, recall, f1 };
}

function tally(
	items: KeyFile["items"],
	label: ReadonlyMap<string, string | null>,
	flaggedNow: ReadonlySet<string>,
): Counts {
	const t = { tp: 0, fp: 0, fn: 0, tn: 0 };
	for (const item of items) {
		const l = label.get(item.blindId);
		if (l !== "yes" && l !== "no") continue;
		const flagged = flaggedNow.has(item.candidateId);
		const slot = flagged ? (l === "yes" ? "tp" : "fp") : l === "yes" ? "fn" : "tn";
		t[slot] += 1;
	}
	return counts(t.tp, t.fp, t.fn, t.tn);
}

/**
 * Items labelled "unsure" are ignored. A frozen item is a true positive when the detector
 * flags it now and the label is "yes", and so on. Recall is over the frozen sample, which
 * over-represents flagged units, so compare runs against each other rather than reading it as
 * a corpus recall.
 */
export function scoreAgainstFrozen(
	frozen: LabelFile,
	key: KeyFile,
	flaggedNow: ReadonlySet<string>,
): { kinds: KindScore[] } {
	const label = new Map(frozen.items.map((i) => [i.blindId, i.label]));
	const kinds = [...new Set(key.items.map((i) => i.kind))].sort();
	return {
		kinds: kinds.map((kind) => {
			const mine = key.items.filter((i) => i.kind === kind);
			return {
				kind,
				tune: tally(
					mine.filter((i) => !i.holdout),
					label,
					flaggedNow,
				),
				held: tally(
					mine.filter((i) => i.holdout),
					label,
					flaggedNow,
				),
			};
		}),
	};
}
