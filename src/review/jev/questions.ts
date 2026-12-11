/**
 * Fixed-label Jev questions per APOSD finding kind. Each main question is
 * phrased so `true` means "the design problem is real", and every packet also
 * asks whether the excerpt is enough to judge (the evidence question). Wording
 * is part of the rubric: changing it changes {@link JEV_RUBRIC_VERSION} and so
 * every cache key.
 */
export const JEV_MODEL = "typesafe/jev-1.14";
export const JEV_ENDPOINT = "https://openrouter.ai/api/alpha/decisions";
export const JEV_RUBRIC_VERSION = "trellis-aposd-jev-v2";

export interface NoulQuestion {
	type: "noul";
	instructions: string;
	criteria: { true: string; false: string };
}

const EVIDENCE: NoulQuestion = {
	type: "noul",
	instructions: "Does the excerpt contain enough context to judge this design question reliably?",
	criteria: {
		true: "The relevant structure and behavior are visible in the excerpt",
		false: "The judgment depends on omitted callers, other files, or runtime behavior",
	},
};

const PROBLEM: Record<string, NoulQuestion> = {
	"aposd.pass-through-class": {
		type: "noul",
		instructions:
			"The excerpt is one Python class. Does it add no real abstraction (no policy, validation, caching, adaptation of the interface or hiding of the wrapped object), so that it is a thin pass-through whose signatures must be repeated whenever the wrapped object changes?",
		criteria: {
			true: "The class only forwards; callers gain nothing over using the wrapped object directly",
			false: "The class hides, adapts, protects or adds behavior that justifies its existence",
		},
	},
	"aposd.pass-through-variable": {
		type: "noul",
		instructions:
			"The excerpts are consecutive functions of a call chain in one module. Is there a parameter that is only passed down through them, never used until the last? If so, is it a pass-through variable that would be better held in a shared object or context, so that adding or changing it repeatedly touches every function in the chain?",
		criteria: {
			true: "The parameter is only threaded along; a shared context would remove the repeated edits",
			false: "The parameter is a natural, explicit input at each step or the chain is incidental",
		},
	},
	"aposd.clone-co-change": {
		type: "noul",
		instructions:
			"These excerpts are similar code regions from different files. Do they implement the same rule, so that a change to one would normally need the same change in the others, making the duplication a maintenance risk?",
		criteria: {
			true: "The copies implement one rule and must be kept in sync",
			false: "The copies are independent or merely similar by coincidence",
		},
	},
};

export function jevQuestionsFor(
	kind: string,
): { problem: NoulQuestion; evidence: NoulQuestion } | null {
	const problem = PROBLEM[kind];
	return problem === undefined ? null : { problem, evidence: EVIDENCE };
}
