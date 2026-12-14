/**
 * Contract of the real routed contrasts (research only; nothing here feeds scoring or an audit
 * path). A contrast is a violation unit and a clean unit of the same code at two points: BEFORE
 * and AFTER a real change (`history`) or before and after a model-written minimal fix (`fixes`).
 * Both are model-labelled by a blind jury, never gold. No code is stored: each side names a unit
 * to re-locate in a checkout, so the files carry no source text.
 */
import { z } from "zod";
import { HARNESS_KINDS } from "./model-harness.ts";

export const SIDE_NAMES = ["violation", "clean"] as const;
export type SideName = (typeof SIDE_NAMES)[number];

export const CONTRAST_SOURCES = ["history", "fixes"] as const;
export type ContrastSource = (typeof CONTRAST_SOURCES)[number];

/** One unit to re-locate: `dir` is relative to the root the source names, `path` to `dir`. */
export const sideSchema = z.strictObject({
	repo: z.string().min(1),
	dir: z.string().min(1),
	path: z.string().min(1),
	/** The class for shallow-module, `module` for exception-density. */
	owner: z.string().min(1),
	line: z.number().int().positive(),
});
export type ContrastSide = z.infer<typeof sideSchema>;

export const votesSchema = z.array(z.enum(["yes", "no", "unsure"]));

export const contrastSchema = z.strictObject({
	pairId: z.string().min(1),
	kind: z.enum(HARNESS_KINDS),
	source: z.enum(CONTRAST_SOURCES),
	/** Repository and file of the violation side: contrasts sharing it are one independent contrast. */
	cluster: z.string().min(1),
	heldout: z.boolean(),
	violation: sideSchema.extend({ band: z.string() }),
	clean: sideSchema,
	/** How the pair was found (window, pin, tip, route), for the report only. */
	meta: z.record(z.string(), z.string()).default({}),
	juryVotes: z.strictObject({ violation: votesSchema, clean: votesSchema }).optional(),
});
export type Contrast = z.infer<typeof contrastSchema>;

/** One row of the key file: what a blind id stands for. */
export const keyRowSchema = z.strictObject({
	id: z.string().min(1),
	pairId: z.string().min(1),
	side: z.enum(SIDE_NAMES),
	source: z.enum(CONTRAST_SOURCES),
	repo: z.string().min(1),
	path: z.string().min(1),
	kind: z.enum(HARNESS_KINDS),
	contrast: contrastSchema,
});
export type KeyRow = z.infer<typeof keyRowSchema>;

export const juryMapSchema = z.record(z.string(), z.enum(["yes", "no", "unsure"]));
