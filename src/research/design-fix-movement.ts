/**
 * Metric movement for the design-fix categoriser (research only): the one margin, how a metric
 * moved against it, the guards that make a movement count, and the verdict. Nothing here sees the
 * triage band: the verdict is the same for flagged cases and exempt controls.
 */

import type { Band } from "./survival.ts";
import { SLOC_TOLERANCE } from "./survival.ts";

/**
 * The one margin: a metric must move by a factor of at least 1 + 0.25 (higher-is-better) or
 * 1 / (1 + 0.25) (lower-is-better) to count as better or worse. It is the survival test's own
 * size tolerance (`SLOC_TOLERANCE`), the existing definition of "materially the same size" that
 * matches controls to cases, so no new constant is introduced: a unit changes materially in the
 * same sense it is matched materially alike. Written before the rule was run on the data; that is
 * not independently verifiable from the history (the rules, code and results landed together).
 */
export const DESIGN_MARGIN = SLOC_TOLERANCE;

/** A movement of at least this share of the margin, but short of it, is too close to call. */
export const NEAR_MARGIN_SHARE = 0.5;

export const CATEGORIES = [
	"fixed",
	"worsened",
	"unrelated-change",
	"removed",
	"unchanged",
	"ambiguous",
] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * There is deliberately no `near-worse`: a `near-better` movement is a possible fix and gets a
 * packet that asks "did this change fix it?", but a movement toward worse inside the margin can
 * never be a fix, so it needs no question and is an `unrelated-change` like any other small move.
 */
export type Movement = "better" | "near-better" | "worse" | "flat";
export type Direction = "higher" | "lower";

/** How far `after` moved toward the healthy side, as a factor above 1 for better. */
function gain(before: number, after: number, direction: Direction): number {
	const [good, bad] = direction === "higher" ? [after, before] : [before, after];
	if (bad === 0) return good > 0 ? Number.POSITIVE_INFINITY : 1;
	return good / bad;
}

/** Movement of one metric against the margin. */
export function movement(before: number, after: number, direction: Direction): Movement {
	const g = gain(before, after, direction);
	if (g >= 1 + DESIGN_MARGIN) return "better";
	if (g >= 1 + DESIGN_MARGIN * NEAR_MARGIN_SHARE) return "near-better";
	if (g <= 1 / (1 + DESIGN_MARGIN)) return "worse";
	return "flat";
}

export interface Measured {
	value: number;
	/** Count the metric is a rate of; a better or worse reading needs it to move the same way. */
	count: number | null;
	/**
	 * The structure the metric is a ratio over (interface members, decisions). A ratio built on
	 * physical lines moves when code is re-wrapped, so a reading only counts when this changed.
	 */
	shape: string | null;
	/**
	 * The unit's text with whitespace and trailing commas removed. Identical content on both sides
	 * is a reformat, whatever the counts say; any real statement change makes it differ.
	 */
	content?: string | null;
	band: Band;
	path: string;
}

type Verdict = [Category, string];

/** The category and reason of a measured movement. The band plays no part: see the module note. */
export function verdict(move: Movement): Verdict {
	if (move === "worse") return ["worsened", "metric moved past the margin away from healthy"];
	if (move === "near-better") return ["ambiguous", "improvement inside the margin boundary zone"];
	if (move === "better") return ["fixed", "metric improved past the margin"];
	return ["unrelated-change", "metric did not cross the margin"];
}

/**
 * A movement only counts when what the metric is a ratio over moved too, on both sides. A rate
 * needs its count to move by the margin the same way (growth dilutes, shrinkage concentrates; a
 * better reading needs the count to fall by the margin, a near-better one by the near margin, a
 * worse one to rise by the margin). A ratio over physical lines needs its structure (interface
 * members and decisions) to have changed, so re-wrapping or reformatting the same code is flat.
 */
export function guardedBy(
	move: Movement,
	before: Measured,
	after: Measured,
): [Movement, string | null] {
	if (move === "flat") return [move, null];
	if (before.content != null && before.content === after.content)
		return ["flat", "reformat guard (normalised content identical)"];
	if (before.content == null && before.shape !== null && before.shape === after.shape)
		return ["flat", "structure guard (interface and decisions unchanged)"];
	if (before.count === null || after.count === null) return [move, null];
	const count = movement(before.count, after.count, "lower");
	const holds =
		move === "better"
			? count === "better"
			: move === "near-better"
				? count === "better" || count === "near-better"
				: count === "worse";
	return holds ? [move, null] : ["flat", "count guard (handler count did not move by the margin)"];
}

export function guarded(move: Movement, before: Measured, after: Measured): Movement {
	return guardedBy(move, before, after)[0];
}

/** Whitespace-free, trailing-comma-free text: equal for re-wrapped code, different for new code. */
export function normalisedContent(lines: readonly string[]): string {
	return lines
		.join("\n")
		.replace(/\s+/g, "")
		.replace(/,([)\]}])/g, "$1");
}
