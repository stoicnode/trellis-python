/**
 * Seeded sampling and label-file format for the APOSD gold set (research only).
 *
 * Nothing here feeds `trellis audit` or scoring. The label file a person fills in
 * hides whether Trellis flagged an item; the separate key file records that, plus
 * which items fall in held-out repositories.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

export const GOLD_KINDS = [
	"aposd.pass-through-method",
	"aposd.pass-through-class",
	"aposd.trivial-accessors",
	"aposd.shallow-module",
	"aposd.exception-density",
	"aposd.repeated-handler",
	"aposd.pass-through-variable",
] as const;
export type GoldKind = (typeof GOLD_KINDS)[number];

/** The question a labeller answers for each kind; "yes" always means the finding is correct. */
export const GOLD_QUESTIONS: Record<GoldKind, string> = {
	"aposd.pass-through-method":
		"Does this method add nothing: it only forwards to another call, with no new behaviour or meaning?",
	"aposd.pass-through-class":
		"Is this class mostly a thin wrapper whose methods just forward to one delegate?",
	"aposd.trivial-accessors":
		"Are the getter/setter pairs here pure ceremony, exposing an attribute with no invariant or behaviour?",
	"aposd.shallow-module":
		"Is the interface of this unit about as complex as what it hides (little functionality for its surface)?",
	"aposd.exception-density":
		"Does this file handle exceptions far more than its job needs, in a way that adds complexity?",
	"aposd.repeated-handler":
		"Are the repeated exception handlers here the same logic that should be defined once?",
	"aposd.pass-through-variable":
		"Is a value threaded through this function only to hand it to another call, unused here?",
};

export interface GoldCandidate {
	/** Stable across runs: repository, path, kind and start line. */
	id: string;
	repository: string;
	kind: GoldKind;
	path: string;
	startLine: number;
	endLine: number;
	flagged: boolean;
	excerpt: string;
}

export const LABEL_VALUES = ["yes", "no", "unsure"] as const;

export const labelItemSchema = z.strictObject({
	blindId: z.string().regex(/^[0-9a-f]{16}$/),
	kind: z.enum(GOLD_KINDS),
	question: z.string().min(1),
	repository: z.string().min(1),
	path: z.string().min(1),
	startLine: z.number().int().positive(),
	endLine: z.number().int().positive(),
	excerpt: z.string(),
	/** Filled in by the labeller; null until then. */
	label: z.enum(LABEL_VALUES).nullable(),
	note: z.string(),
});
export type LabelItem = z.infer<typeof labelItemSchema>;

export const labelFileSchema = z.strictObject({
	version: z.literal(1),
	seed: z.string().min(1),
	instructions: z.string().min(1),
	items: z.array(labelItemSchema),
});
export type LabelFile = z.infer<typeof labelFileSchema>;

export const keyFileSchema = z.strictObject({
	version: z.literal(1),
	seed: z.string().min(1),
	holdoutRepositories: z.array(z.string().min(1)),
	items: z.array(
		z.strictObject({
			blindId: z.string().regex(/^[0-9a-f]{16}$/),
			candidateId: z.string().min(1),
			kind: z.enum(GOLD_KINDS),
			flagged: z.boolean(),
			holdout: z.boolean(),
		}),
	),
	shortfalls: z.array(
		z.strictObject({
			kind: z.enum(GOLD_KINDS),
			stratum: z.enum(["flagged", "unflagged"]),
			wanted: z.number().int(),
			got: z.number().int(),
		}),
	),
});
export type KeyFile = z.infer<typeof keyFileSchema>;

export interface SamplingOptions {
	seed: string;
	flaggedPerKind?: number;
	unflaggedPerKind?: number;
	holdoutCount?: number;
}

const INSTRUCTIONS =
	"For each item, answer the question with yes, no or unsure in `label` (optional `note`). " +
	"Judge the code shown, not who wrote it. Do not look at Trellis output while labelling.";

function digest(seed: string, domain: string, value: string): string {
	return createHash("sha256").update(`${seed}\0${domain}\0${value}`).digest("hex");
}

function shuffled<T>(items: readonly T[], seed: string, domain: string, id: (t: T) => string): T[] {
	return [...items].sort(
		(a, b) =>
			digest(seed, domain, id(a)).localeCompare(digest(seed, domain, id(b))) ||
			id(a).localeCompare(id(b)),
	);
}

/** Pick `count` repositories to hold out, by seeded hash; the choice is stable per seed. */
export function pickHoldout(repositories: readonly string[], seed: string, count = 4): string[] {
	const unique = [...new Set(repositories)].sort();
	if (count > unique.length) throw new Error("holdout count exceeds repository count");
	return shuffled(unique, seed, "holdout", (r) => r)
		.slice(0, count)
		.sort();
}

/**
 * Per kind, draw `flaggedPerKind` flagged and `unflaggedPerKind` unflagged candidates.
 * Held-out repositories get a quota proportional to their share of repositories, so the
 * held-out slice exists for every kind. Pools smaller than a quota are reported, not an error.
 */
export function sampleGoldSet(
	candidates: readonly GoldCandidate[],
	options: SamplingOptions,
): { labels: LabelFile; key: KeyFile } {
	const { seed, flaggedPerKind = 30, unflaggedPerKind = 20, holdoutCount = 4 } = options;
	const repositories = [...new Set(candidates.map((c) => c.repository))].sort();
	const holdout = new Set(pickHoldout(repositories, seed, holdoutCount));
	const share = holdout.size / repositories.length;
	const chosen: Array<{ c: GoldCandidate; held: boolean }> = [];
	const shortfalls: KeyFile["shortfalls"] = [];
	for (const kind of GOLD_KINDS) {
		for (const flagged of [true, false]) {
			const wanted = flagged ? flaggedPerKind : unflaggedPerKind;
			const stratum = flagged ? "flagged" : "unflagged";
			const pool = candidates.filter((c) => c.kind === kind && c.flagged === flagged);
			const heldQuota = Math.round(wanted * share);
			const take = (held: boolean, quota: number) =>
				shuffled(
					pool.filter((c) => holdout.has(c.repository) === held),
					seed,
					`${kind}-${stratum}-${held ? "held" : "tune"}`,
					(c) => c.id,
				).slice(0, quota);
			const picked = [
				...take(true, heldQuota).map((c) => ({ c, held: true })),
				...take(false, wanted - heldQuota).map((c) => ({ c, held: false })),
			];
			chosen.push(...picked);
			if (picked.length < wanted) shortfalls.push({ kind, stratum, wanted, got: picked.length });
		}
	}
	const blinded = shuffled(
		chosen.map((entry) => ({ ...entry, blindId: digest(seed, "blind", entry.c.id).slice(0, 16) })),
		seed,
		"order",
		(e) => e.blindId,
	);
	return {
		labels: {
			version: 1,
			seed,
			instructions: INSTRUCTIONS,
			items: blinded.map(({ c, blindId }) => ({
				blindId,
				kind: c.kind,
				question: GOLD_QUESTIONS[c.kind],
				repository: c.repository,
				path: c.path,
				startLine: c.startLine,
				endLine: c.endLine,
				excerpt: c.excerpt,
				label: null,
				note: "",
			})),
		},
		key: {
			version: 1,
			seed,
			holdoutRepositories: [...holdout].sort(),
			items: blinded.map(({ c, blindId, held }) => ({
				blindId,
				candidateId: c.id,
				kind: c.kind,
				flagged: c.flagged,
				holdout: held,
			})),
			shortfalls,
		},
	};
}

/** Progress of a label file: how many items still need a label. */
export function labelProgress(file: LabelFile): { total: number; labelled: number } {
	return { total: file.items.length, labelled: file.items.filter((i) => i.label !== null).length };
}
