/** Shared shapes for the deterministic APOSD design review (unscored, Python-first). */
import type { Finding, SourceSet } from "../contract/index.ts";
import type { PythonAposdFacts } from "../python/aposd-facts.ts";
import type { PythonFileSyntax } from "../syntax/types.ts";

/** Starting values from the book, tool defaults or judgment. None is calibrated. */
export const APOSD_THRESHOLDS = {
	classDelegateForwarders: 3,
	accessorPairs: 3,
	depthMinInterface: 8,
	depthMaxRatio: 1.25,
	depthMinMethods: 3,
	silentBroadHandlers: 3,
	repeatedHandlerFunctions: 3,
	passThroughIntermediates: 2,
	passThroughDeepIntermediates: 4,
} as const;

export interface AposdFile {
	file: PythonFileSyntax;
	sourceSet: SourceSet;
	facts: PythonAposdFacts;
	/** Share of window commits touching this file; null without usable history. */
	commitShare: number | null;
}

/** Owner identity: unique per file, else explicitly ambiguous (compare cannot match it). */
export function ownerFacts(
	ownerKey: string,
	counts: ReadonlyMap<string, number>,
): {
	ownerKey: string | null;
	identityState: "identified" | "ambiguous";
	identityReason: string | null;
} {
	const duplicate = (counts.get(ownerKey) ?? 0) > 1;
	return {
		ownerKey: duplicate ? null : ownerKey,
		identityState: duplicate ? "ambiguous" : "identified",
		identityReason: duplicate ? "duplicate-owner" : null,
	};
}

export function ownerCounts(file: AposdFile): Map<string, number> {
	const counts = new Map<string, number>();
	for (const item of [...file.facts.callables, ...file.facts.classes])
		counts.set(item.ownerKey, (counts.get(item.ownerKey) ?? 0) + 1);
	return counts;
}

export function baseFacts(file: AposdFile): {
	language: "python";
	sourceSet: SourceSet;
	commitShare?: number;
} {
	return {
		language: "python",
		sourceSet: file.sourceSet,
		...(file.commitShare === null ? {} : { commitShare: file.commitShare }),
	};
}

export type FindingList = Finding[];
