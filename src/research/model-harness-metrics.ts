/**
 * Metrics over a harness record (research only): accuracy, precision and recall of the
 * majority-of-k verdict against labels, stability across runs, direction on contrasts (violation
 * versus clean units), and the end-to-end comparison of deterministic-only, model-only and
 * triage-then-model. Items asked but unanswered (failures, cap stops) stay in every denominator as
 * `no answer`. Held-out items count only in one aggregate row. The ship gate is in
 * model-harness-gate.ts.
 */
import {
	type Answer,
	askedBy,
	type ItemMeta,
	type RunRecord,
	type Triage,
	type Verdict,
} from "./model-harness.ts";
import type { Direction } from "./model-harness-direction.ts";
import { directionOf } from "./model-harness-direction.ts";
import {
	type Judged,
	majority,
	mean,
	modalShare,
	type Rate,
	rate,
	SCORE,
	sd,
} from "./model-harness-stats.ts";

export function judge(record: RunRecord): Judged[] {
	const byItem = new Map<string, Answer[]>();
	for (const answer of record.answers)
		byItem.set(answer.item, [...(byItem.get(answer.item) ?? []), answer]);
	const asked = new Set(askedBy(record.arm, record.items).map((i) => i.id));
	return record.items
		.filter((meta) => asked.has(meta.id))
		.map((meta) => {
			const answers = byItem.get(meta.id) ?? [];
			const verdicts = answers.map((a) => a.verdict);
			return {
				meta,
				verdicts,
				problems: answers.flatMap((a) => (a.problem === undefined ? [] : [a.problem])),
				scores: answers.map((a) => a.problem ?? SCORE[a.verdict]),
				vote: answers.length === 0 ? "none" : majority(verdicts),
				truncated: answers.some((a) => a.truncated === true),
				complete: answers.length >= record.runs,
			};
		});
}

export interface Accuracy {
	items: number;
	accuracy: Rate;
	precision: Rate;
	recall: Rate;
	/** Uncertain or unanswered: both leave the unit undecided. */
	unsure: Rate;
	/** Items with no answer at all (failed, or never asked because of the cap). */
	noAnswer: number;
	/** Items whose unit did not fit a packet (answered uncertain without a request). */
	truncated: number;
}

export function accuracyOf(judged: readonly Judged[]): Accuracy {
	const labelled = judged.filter((j) => j.meta.label !== null);
	const positive = (j: Judged) => j.meta.label === "yes";
	const hits = labelled.filter((j) => j.vote === (positive(j) ? "supports" : "contradicts"));
	const said = labelled.filter((j) => j.vote === "supports");
	const truePositive = said.filter(positive).length;
	return {
		items: judged.length,
		accuracy: rate(hits.length, labelled.length),
		precision: rate(truePositive, said.length),
		recall: rate(truePositive, labelled.filter(positive).length),
		unsure: rate(
			judged.filter((j) => j.vote === "uncertain" || j.vote === "none").length,
			judged.length,
		),
		noAnswer: judged.filter((j) => j.vote === "none").length,
		truncated: judged.filter((j) => j.truncated).length,
	};
}

export interface Stability {
	/** Items measured: answered in every run, not truncated, with two or more runs. */
	items: number;
	/** Share of measured items whose k answers all agree. */
	unanimous: Rate;
	meanFlipRate: number | null;
	/** Mean over measured items of the SD of `problem` across runs; null without numeric answers. */
	meanProblemSd: number | null;
	/** Asked items left out because some run has no answer (failed or skipped). */
	incomplete: number;
	/** Asked items left out because the unit did not fit a packet (reported separately). */
	truncated: number;
}

export function stabilityOf(judged: readonly Judged[], runs: number): Stability {
	const truncated = judged.filter((j) => j.truncated);
	const incomplete = judged.filter((j) => !j.truncated && !j.complete);
	const multi = runs < 2 ? [] : judged.filter((j) => !j.truncated && j.complete);
	const sds = multi
		.filter((j) => j.problems.length === j.verdicts.length)
		.map((j) => sd(j.problems));
	return {
		items: multi.length,
		unanimous: rate(multi.filter((j) => modalShare(j.verdicts) === 1).length, multi.length),
		meanFlipRate: multi.length === 0 ? null : mean(multi.map((j) => 1 - modalShare(j.verdicts))),
		meanProblemSd: sds.length === 0 ? null : mean(sds),
		incomplete: incomplete.length,
		truncated: truncated.length,
	};
}

export interface EndToEnd {
	items: number;
	deterministicOnly: Accuracy;
	modelOnly: Accuracy;
	triageThenModel: Accuracy;
	/** Share of items each stage decided in triage-then-model. */
	decidedBy: { deterministic: number; model: number };
}

/** Deterministic verdict: flag is a positive call; exempt and not-yet-routed units are not flagged. */
const DETERMINISTIC: Record<Triage, Verdict> = {
	flag: "supports",
	exempt: "contradicts",
	"needs-model": "contradicts",
};

/** All three columns cover the same `metas`; a unit the model never answered is `no answer`. */
function endToEnd(judgedAll: readonly Judged[], metas: readonly ItemMeta[]): EndToEnd {
	const asVote = (meta: ItemMeta, vote: Judged["vote"]): Judged => ({
		meta,
		verdicts: [],
		problems: [],
		scores: [],
		vote,
		truncated: false,
		complete: true,
	});
	const byId = new Map(judgedAll.map((j) => [j.meta.id, j]));
	const model = metas.map((m) => byId.get(m.id) ?? asVote(m, "none"));
	const combined = metas.map((m) => {
		if (m.triage !== "needs-model") return asVote(m, DETERMINISTIC[m.triage]);
		const vote = byId.get(m.id)?.vote ?? "none";
		// An uncertain model answer leaves the unit not flagged.
		return asVote(m, vote === "none" ? "none" : vote === "supports" ? vote : "contradicts");
	});
	const routed = metas.filter((m) => m.triage === "needs-model").length;
	return {
		items: metas.length,
		deterministicOnly: accuracyOf(metas.map((m) => asVote(m, DETERMINISTIC[m.triage]))),
		modelOnly: accuracyOf(model),
		triageThenModel: accuracyOf(combined),
		decidedBy: {
			deterministic: metas.length === 0 ? 0 : (metas.length - routed) / metas.length,
			model: metas.length === 0 ? 0 : routed / metas.length,
		},
	};
}

export interface Group {
	kind: string;
	source: string;
	accuracy: Accuracy;
	stability: Stability;
	direction: Direction;
	/**
	 * The same measures restricted to items triage routed to a model (the ship-gate population);
	 * its direction counts only contrasts whose violation side was routed, shape-confounded
	 * contrasts excluded.
	 */
	routed: { accuracy: Accuracy; stability: Stability; direction: Direction };
	endToEnd: EndToEnd;
}

interface Scope {
	record: RunRecord;
	minDelta: number;
	withPairs: boolean;
}

function groupOf(
	scope: Scope,
	judged: readonly Judged[],
	metas: readonly ItemMeta[],
	kind: string,
	source: string,
): Group {
	const { record, minDelta, withPairs } = scope;
	const pairs = withPairs ? record.pairs : [];
	const routed = judged.filter((j) => j.meta.triage === "needs-model");
	return {
		kind,
		source,
		accuracy: accuracyOf(judged),
		stability: stabilityOf(judged, record.runs),
		direction: directionOf(pairs, judged, { minDelta, excludeConfounded: false }),
		routed: {
			accuracy: accuracyOf(routed),
			stability: stabilityOf(routed, record.runs),
			direction: directionOf(pairs, judged, {
				minDelta,
				excludeConfounded: true,
				only: (v) => v.meta.triage === "needs-model",
			}),
		},
		endToEnd: endToEnd(judged, metas),
	};
}

export interface Metrics {
	provenance: Pick<RunRecord, "juror" | "model" | "arm" | "preamble" | "runs" | "rubric">;
	groups: Group[];
	/** Held-out items, in aggregate only (`null` when none were loaded). */
	holdout: Group | null;
	spend: RunRecord["spend"];
	abort: string | null;
	/** Failure counts by error class. */
	failures: Record<string, number>;
	/** Model names the endpoint or CLI reported across answers. */
	reportedModels: string[];
	answered: number;
	items: number;
	minDelta: number;
}

export const DEFAULT_MIN_DELTA = 0.1;

/**
 * Every (kind, source) group, plus `all` rollups; held-out items only in the aggregate row. The
 * `all` source rolls up every source except `routed-real`, which is reported only on its own.
 */
export function computeMetrics(record: RunRecord, minDelta = DEFAULT_MIN_DELTA): Metrics {
	const judged = judge(record);
	const open = judged.filter((j) => !j.meta.holdout);
	const metas = record.items.filter((m) => !m.holdout);
	const kinds = [...new Set(metas.map((m) => m.kind))].sort();
	const sources = [...new Set(metas.map((m) => m.source))].sort();
	const scope: Scope = { record, minDelta, withPairs: true };
	const groups: Group[] = [];
	for (const kind of ["all", ...kinds])
		for (const source of ["all", ...sources]) {
			const fits = (m: ItemMeta): boolean =>
				(kind === "all" || m.kind === kind) &&
				(source === "all" ? m.source !== "routed-real" : m.source === source);
			const mine = metas.filter(fits);
			if (mine.length === 0) continue;
			groups.push(
				groupOf(
					scope,
					open.filter((j) => fits(j.meta)),
					mine,
					kind,
					source,
				),
			);
		}
	const held = record.items.filter((m) => m.holdout);
	const failures: Record<string, number> = {};
	for (const failure of record.failures)
		failures[failure.error] = (failures[failure.error] ?? 0) + 1;
	return {
		provenance: {
			juror: record.juror,
			model: record.model,
			arm: record.arm,
			preamble: record.preamble,
			runs: record.runs,
			rubric: record.rubric,
		},
		groups,
		holdout:
			held.length === 0
				? null
				: groupOf(
						{ ...scope, withPairs: false },
						judged.filter((j) => j.meta.holdout),
						held,
						"all",
						"holdout",
					),
		spend: record.spend,
		abort: record.abort,
		failures,
		reportedModels: [
			...new Set(
				record.answers.flatMap((a) => (a.reportedModel === undefined ? [] : [a.reportedModel])),
			),
		].sort(),
		answered: record.answers.length,
		items: record.items.length,
		minDelta,
	};
}
