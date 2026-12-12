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
		"Is the parameter named in `focus` handed down through two or more functions that never use it, before something finally reads it? (Functions shown: the one that receives it, then where it goes.)",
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
	/** What inside the unit the question is about (e.g. a parameter name); "" when the unit itself. */
	focus: string;
	excerpt: string;
}

export const LABEL_VALUES = ["yes", "no", "unsure"] as const;

export const labelItemSchema = z.strictObject({
	blindId: z.string().regex(/^[0-9a-f]{16}$/),
	kind: z.enum(GOLD_KINDS),
	question: z.string().min(1),
	focus: z.string(),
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
	/** Candidate pool size per kind and stratum, for turning sample rates into corpus estimates. */
	pools: z.array(
		z.strictObject({
			kind: z.enum(GOLD_KINDS),
			stratum: z.enum(["flagged", "unflagged"]),
			size: z.number().int().nonnegative(),
		}),
	),
	shortfalls: z.array(
		z.strictObject({
			kind: z.enum(GOLD_KINDS),
			stratum: z.enum(["flagged", "unflagged"]),
			note: z.string(),
			wanted: z.number().int(),
			got: z.number().int(),
		}),
	),
});
export type KeyFile = z.infer<typeof keyFileSchema>;

export interface SamplingOptions {
	seed: string;
	/** Every repository in the manifest, so the holdout never depends on which ones had candidates. */
	repositories: readonly string[];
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

/** Shuffle each repository's items, then interleave so no repository dominates a slice. */
function balanced(items: readonly GoldCandidate[], seed: string, domain: string): GoldCandidate[] {
	const byRepo = new Map<string, GoldCandidate[]>();
	for (const item of items)
		byRepo.set(item.repository, [...(byRepo.get(item.repository) ?? []), item]);
	const queues = shuffled([...byRepo.keys()], seed, `${domain}-repos`, (r) => r).map((repo) =>
		shuffled(byRepo.get(repo) ?? [], seed, `${domain}-${repo}`, (c) => c.id),
	);
	const out: GoldCandidate[] = [];
	for (let round = 0; out.length < items.length; round++)
		for (const queue of queues) {
			const item = queue[round];
			if (item !== undefined) out.push(item);
		}
	return out;
}

function assertUnique(candidates: readonly GoldCandidate[]): void {
	const seen = new Set<string>();
	for (const c of candidates) {
		if (seen.has(c.id)) throw new Error(`duplicate candidate id: ${c.id}`);
		seen.add(c.id);
	}
}

function drawStratum(
	pool: readonly GoldCandidate[],
	holdout: ReadonlySet<string>,
	share: number,
	wanted: number,
	seed: string,
	domain: string,
): { picked: Array<{ c: GoldCandidate; held: boolean }>; note: string } {
	const slice = (held: boolean) =>
		balanced(
			pool.filter((c) => holdout.has(c.repository) === held),
			seed,
			`${domain}-${held ? "held" : "tune"}`,
		);
	const heldPool = slice(true);
	const tunePool = slice(false);
	const heldTake = Math.min(heldPool.length, Math.round(wanted * share));
	const tuneTake = Math.min(tunePool.length, wanted - heldTake);
	const extraHeld = Math.min(heldPool.length - heldTake, wanted - heldTake - tuneTake);
	return {
		picked: [
			...heldPool.slice(0, heldTake + extraHeld).map((c) => ({ c, held: true })),
			...tunePool.slice(0, tuneTake).map((c) => ({ c, held: false })),
		],
		note: `pool has ${heldPool.length} held-out and ${tunePool.length} other`,
	};
}

interface DrawContext {
	holdout: ReadonlySet<string>;
	share: number;
	seed: string;
	flaggedPerKind: number;
	unflaggedPerKind: number;
}

function drawKind(kindPool: readonly GoldCandidate[], flagged: boolean, ctx: DrawContext) {
	const wanted = flagged ? ctx.flaggedPerKind : ctx.unflaggedPerKind;
	const stratum = flagged ? ("flagged" as const) : ("unflagged" as const);
	const kind = kindPool[0]?.kind ?? "none";
	if (!flagged && !kindPool.some((c) => c.flagged))
		return {
			picked: [],
			shortfall: { stratum, note: "skipped: kind has no flagged items", wanted, got: 0 },
		};
	const pool = kindPool.filter((c) => c.flagged === flagged);
	const drawn = drawStratum(pool, ctx.holdout, ctx.share, wanted, ctx.seed, `${kind}-${stratum}`);
	return {
		picked: drawn.picked,
		shortfall:
			drawn.picked.length < wanted
				? { stratum, note: drawn.note, wanted, got: drawn.picked.length }
				: null,
	};
}

/**
 * Per kind, draw `flaggedPerKind` flagged and `unflaggedPerKind` unflagged candidates.
 * Held-out repositories get a proportional quota; whatever one slice cannot fill is
 * backfilled from the other. A kind with no flagged candidates is skipped entirely, since
 * its unflagged items could not support a precision estimate.
 */
export function sampleGoldSet(
	candidates: readonly GoldCandidate[],
	options: SamplingOptions,
): { labels: LabelFile; key: KeyFile } {
	const { seed, flaggedPerKind = 30, unflaggedPerKind = 20, holdoutCount = 4 } = options;
	assertUnique(candidates);
	const holdout = new Set(pickHoldout(options.repositories, seed, holdoutCount));
	const share = holdout.size / new Set(options.repositories).size;
	const chosen: Array<{ c: GoldCandidate; held: boolean }> = [];
	const shortfalls: KeyFile["shortfalls"] = [];
	const pools: KeyFile["pools"] = [];
	for (const kind of GOLD_KINDS) {
		const kindPool = candidates.filter((c) => c.kind === kind);
		for (const stratum of ["flagged", "unflagged"] as const)
			pools.push({
				kind,
				stratum,
				size: kindPool.filter((c) => c.flagged === (stratum === "flagged")).length,
			});
		for (const flagged of [true, false]) {
			const drawn = drawKind(kindPool, flagged, {
				holdout,
				share,
				seed,
				flaggedPerKind,
				unflaggedPerKind,
			});
			chosen.push(...drawn.picked);
			if (drawn.shortfall) shortfalls.push({ kind, ...drawn.shortfall });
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
			instructions: INSTRUCTIONS,
			items: blinded.map(({ c, blindId }) => ({
				blindId,
				kind: c.kind,
				question: GOLD_QUESTIONS[c.kind],
				focus: c.focus,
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
			pools,
			shortfalls,
		},
	};
}

/** Progress of a label file: how many items still need a label. */
export function labelProgress(file: LabelFile): { total: number; labelled: number } {
	return { total: file.items.length, labelled: file.items.filter((i) => i.label !== null).length };
}
