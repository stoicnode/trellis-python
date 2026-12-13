/** What a triaged finding hands the Jev stage: the code spans, the computed counts and the ask order. */
import type { Finding } from "../../contract/index.ts";
import type { Span } from "./packet.ts";
import { isTriagedKind, type PartialShown, type PreambleCounts } from "./questions.ts";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

/** The spans triage chose, as spans of the finding's file; empty when it chose none. */
export function triageSpans(finding: Finding): Span[] {
	const list = finding.facts?.packetSpans;
	if (!isTriagedKind(finding.kind) || !Array.isArray(list)) return [];
	return list.flatMap((item): Span[] =>
		isRecord(item) && typeof item.startLine === "number" && typeof item.endLine === "number"
			? [{ path: finding.path, from: item.startLine, to: item.endLine }]
			: [],
	);
}

const number = (table: Record<string, unknown>, key: string): number => {
	const value = table[key];
	return typeof value === "number" ? value : 0;
};

/** The counts a triaged finding's question states; null for kinds without a computed preamble. */
export function preambleCounts(finding: Finding): PreambleCounts | null {
	const facts = finding.facts ?? {};
	const shallow = facts.shallowFacts;
	const density = facts.densityFacts;
	if (finding.kind === "aposd.shallow-module" && isRecord(shallow))
		return {
			I: number(shallow, "publicMethods"),
			thin: number(shallow, "thinMethods"),
			P: number(shallow, "passThroughMethods"),
			delegating: number(shallow, "delegatingMethods"),
		};
	if (finding.kind === "aposd.exception-density" && isRecord(density))
		return {
			H: number(density, "handlers"),
			handlerFunctions: number(density, "handlerFunctions"),
			default: number(density, "defaultHandlers"),
			silentBroad: number(density, "silentBroadHandlers"),
			broadSuppress: number(density, "broadSuppressSites"),
			translation: number(density, "translationHandlers"),
			targets: number(density, "translationTargets"),
			raiseSites: number(density, "raiseSites"),
		};
	return null;
}

/** How much of the unit the chosen spans show; null when they show all of it. */
export function partialShown(finding: Finding): PartialShown | null {
	const partial = finding.facts?.packetPartial;
	return isRecord(partial) &&
		typeof partial.shown === "number" &&
		typeof partial.total === "number" &&
		typeof partial.unit === "string"
		? { shown: partial.shown, total: partial.total, unit: partial.unit }
		: null;
}

/** Order for the packet cap within a kind: higher is asked first; findings without triage rank zero. */
export function triagePriority(finding: Finding): number {
	const value = finding.facts?.triagePriority;
	return typeof value === "number" ? value : 0;
}

/** The parameter a pass-through-variable finding is about; null for other kinds or when absent. */
export function passThroughParameter(finding: Finding): string | null {
	const name = finding.facts?.parameter;
	return finding.kind === "aposd.pass-through-variable" && typeof name === "string" ? name : null;
}
