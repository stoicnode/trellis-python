/** Shared shapes for the deterministic APOSD design review (unscored, Python-first). */
import type { Finding, Range, SourceSet } from "../contract/index.ts";
import type { CallableFact, ClassFact, PythonAposdFacts } from "../python/aposd-facts.ts";
import type { PythonFileSyntax } from "../syntax/types.ts";

/** Starting values from the book, tool defaults or judgment. None is calibrated. */
export const APOSD_THRESHOLDS = {
	classDelegateForwarders: 3,
	accessorPairs: 3,
	depthMinInterface: 8,
	shallowMinMethods: 2,
	shallowPassThroughMin: 3,
	shallowPassThroughShare: 0.75,
	shallowDecisionsPerMethod: 1 / 3,
	/** Distinct attributes behind getter/setter pass-throughs before accessor pairs count. */
	shallowAccessorAttributes: 3,
	avoidableHandlers: 4,
	/** Repeated default handlers inside one function before they count as avoidable (R2 sub-rule W1a). */
	avoidableRepeatInFunction: 4,
	avoidableShare: 1 / 4,
	fanOutTypes: 3,
	rethrowChain: 3,
	blanketSites: 2,
	repeatedHandlerFunctions: 3,
	passThroughIntermediates: 2,
	passThroughDeepIntermediates: 4,
	/** Triage (needs-model band selection). Fitted or unverified values are marked in docs/aposd-review.md. */
	triageSuperForwardShare: 0.75,
	triageConformerShare: 0.75,
	triageThinSloc: 3,
	triageThinShare: 0.75,
	triageThinMinMethods: 3,
	triageNarrowMethods: 2,
	triageDelegatingShare: 0.75,
	triageStrictR2Handlers: 6,
	triageStrictR2Share: 0.5,
	triageStrictR2wHandlers: 8,
	triageStrictR2wShare: 0.75,
	triageStrictBlanketSites: 3,
	triageStrictTargets: 4,
	triageStrictChainHandlers: 4,
	triageStrictChainLinks: 3,
	triageSilentBroadHandlers: 2,
	triageBroadSuppressSites: 1,
	triageTranslationHandlers: 3,
	triageTranslationTargets: 2,
	triageRaisingClasses: 2,
	triageRaisingFunctions: 3,
	triageRaisingShare: 0.5,
	triageRaiseSites: 6,
	triageRaiseDensity: 0.2,
	triageMaxSpans: 4,
	triageClassChars: 6000,
} as const;

export type TriageBand = "flag" | "needs-model" | "exempt";

/** The outcome of deterministic triage for one unit; `reason` names why an exempt unit was dropped. */
export interface Triage {
	band: TriageBand;
	/** Band identifiers that matched (S1, M1.., R2.., N1..). Empty for exempt units. */
	bands: string[];
	reason: string | null;
}

export interface LineSpan {
	startLine: number;
	endLine: number;
}

/** A packet that shows only some of the units it is about: `shown` of `total` `unit`s. */
export interface PacketPartial {
	shown: number;
	total: number;
	unit: string;
}

/** The code spans a model sees for one finding and whether they are only part of it. */
export interface PacketSpans {
	spans: LineSpan[];
	partial: PacketPartial | null;
}

/** The lines a source range covers. */
export const lineSpan = (range: Range): LineSpan => ({
	startLine: range.start.line,
	endLine: range.end.line,
});

/** Three-decimal rounding for emitted ratios. */
export const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** Sum of a per-callable number. */
export const sumBy = (fns: readonly CallableFact[], pick: (fn: CallableFact) => number): number =>
	fns.reduce((total, fn) => total + pick(fn), 0);

/** `Exception` and `BaseException`: catching either catches everything that matters. */
export const CATCH_ALL: ReadonlySet<string> = new Set(["Exception", "BaseException"]);

/**
 * Every shallow-module and exception-density finding is advisory. A blind three-model jury found
 * 0 of 8 shallow-module and 2 of 9 exception-density flags real on production code, and the
 * "strong" rules were among the wrong ones, so no rule has earned the tier. PROMOTION_BAR: promote
 * a rule to "strong" only at >=70% jury precision on >=30 real flags.
 */
export type Confidence = "strong" | "advisory";
export const ADVISORY: Confidence = "advisory";
export const PROMOTION_BAR = { precision: 0.7, flags: 30 } as const;

/** Last dotted segment of a name: `a.b.C` becomes `C`. */
export const lastSegment = (name: string): string => name.split(".").at(-1) ?? name;

/** The methods defined directly in a class body (nested functions excluded). */
export function methodsOf(file: AposdFile, cls: ClassFact): CallableFact[] {
	return file.facts.callables.filter(
		(fn) => fn.classIndex === cls.index && fn.parentCallable === null,
	);
}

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
