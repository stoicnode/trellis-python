/** Shared shapes of the commit categoriser (research only; no model, no scoring input). */

import type { AmbiguityPacket } from "./design-fix.ts";

/** The APOSD design problems a commit can fix: the trellis checker's own finding kinds. */
export const FIX_KINDS = [
	"shallow-module",
	"pass-through-method",
	"pass-through-variable",
	"pass-through-class",
	"exception-density",
	"repeated-handler",
] as const;
export type FixKind = (typeof FIX_KINDS)[number];

export const COMMIT_CATEGORIES = [...FIX_KINDS, "no-design-problem", "mixed", "ambiguous"] as const;
export type CommitCategory = (typeof COMMIT_CATEGORIES)[number];

/** What the rules concluded for one kind in one commit. */
export type KindVerdict = "fixed" | "ambiguous" | "worsened" | "none";

export interface KindDelta {
	kind: FixKind;
	verdict: KindVerdict;
	/** Findings (or non-exempt units) of the kind in the touched files before and after. */
	before: number;
	after: number;
	/** Parent findings that vanished for a design reason (counted as fixes). */
	removed: number;
	/** Child findings with no parent counterpart. */
	added: number;
	/** Parent findings that only moved or were renamed (never a fix). */
	moved: number;
	/** Parent findings whose evidence is near the margin or conflicting. */
	uncertain: number;
	/** Parent paths of the fixed units, for the overlap rule. */
	paths: string[];
	notes: string[];
}

export interface CommitInput {
	repository: string;
	hash: string;
	subject: string;
	/** Touched `.py` files at the parent and the child (a path absent on a side did not exist). */
	parent: ReadonlyMap<string, string>;
	child: ReadonlyMap<string, string>;
	/** Parent path to child path for renamed files (`git diff -M`). */
	renames: ReadonlyMap<string, string>;
}

export interface CommitFix {
	repository: string;
	hash: string;
	subject: string;
	category: CommitCategory;
	/** The kinds behind `mixed`, or the single fixed kind, else empty. */
	kinds: FixKind[];
	/** The WHAT label(s) derived cheaply from the diff, empty when none applies. */
	what: string[];
	deltas: KindDelta[];
	reason: string;
	/** Present exactly when the category is `ambiguous`. */
	packet: CommitPacket | null;
}

/** One yes/no question for a model, with capped evidence (the packet is data; no model is called). */
export interface CommitPacket {
	repository: string;
	hash: string;
	subject: string;
	question: string;
	reason: string;
	candidateKinds: FixKind[];
	deltas: KindDelta[];
	before: PacketFile[];
	after: PacketFile[];
	/** The unit-level packet of the design-fix categoriser, when one produced the ambiguity. */
	unit: AmbiguityPacket | null;
}

export interface PacketFile {
	path: string;
	text: string;
	truncated: boolean;
}
