/**
 * Fixed-label Jev questions per APOSD finding kind. Each main question is
 * phrased so `true` means "the design problem is real", and every packet also
 * asks whether the excerpt is enough to judge (the evidence question). Wording
 * is part of the rubric: changing it changes {@link JEV_RUBRIC_VERSION} and so
 * every cache key.
 */
export const JEV_MODEL = "liquid/d1.3-ultra";
export const JEV_ENDPOINT = "https://openrouter.ai/api/alpha/decisions";
export const JEV_RUBRIC_VERSION = "trellis-aposd-jev-v5";

/** The most decision packets one review run asks a model about unless `review.maxDecisionPackets` says otherwise. */
export const DEFAULT_MAX_DECISION_PACKETS = 12;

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

/** Counts the triage computed for a unit, filled into the neutral preamble of its question. */
export type PreambleCounts = Readonly<Record<string, number>>;

/** A packet that shows `shown` of `total` units (`unit` is plural, e.g. "functions"). */
export interface PartialShown {
	shown: number;
	total: number;
	unit: string;
}

/** A computed count stated in the preamble; a clause with a zero count is left out unless `always`. */
interface Clause {
	key: string;
	text: string;
	always?: true;
}

interface TriagedQuestion {
	intro: string;
	clauses: Clause[];
	judge: string;
	criteria: NoulQuestion["criteria"];
}

/**
 * Questions for the triaged kinds. The preamble states computed counts only (no verdict, no claim
 * about what the unit is); without it the same judgement is asked on the code alone, so a harness
 * can A/B the preamble. Every clause restates one fact of the triage table.
 */
const TRIAGED: Record<string, TriagedQuestion> = {
	"aposd.shallow-module": {
		intro: "The excerpt is one Python class.",
		clauses: [
			{ key: "I", text: "{I} public methods", always: true },
			{ key: "thin", text: "{thin} are three lines or fewer with no branch" },
			{
				key: "P",
				text: "{P} are pass-through (forward, mirror or expose a held object or base class)",
			},
			{
				key: "delegating",
				text: "{delegating} call a held object and no method of their own class",
			},
		],
		judge:
			"does the class hide anything from its callers (a policy, an invariant, a sequencing rule, a narrower or differently-shaped interface, a decision about the wrapped object), or must a caller know everything it would need to use the underlying object or fields directly?",
		criteria: {
			true: "Callers learn an interface about as large as what it does; nothing is hidden.",
			false: "It hides, narrows, protects or decides something.",
		},
	},
	"aposd.exception-density": {
		intro: "The excerpts are the functions of one Python module that handle or raise exceptions.",
		clauses: [
			{ key: "H", text: "{H} handlers in {handlerFunctions} functions" },
			{
				key: "default",
				text: "{default} neither re-raise, use the caught exception nor call anything but a logger",
			},
			{
				key: "silentBroad",
				text: "{silentBroad} catch Exception or everything and do nothing with it",
			},
			{ key: "broadSuppress", text: "{broadSuppress} suppress Exception" },
			{
				key: "translation",
				text: "{translation} raise one of the module's own exception types ({targets} distinct)",
			},
			{
				key: "raiseSites",
				text: "{raiseSites} raise statements outside handlers",
			},
		],
		judge:
			"are these failures ones the module could define away (a harmless default result, normalised input, one handler at a boundary), so that the handling or raising shown adds special cases for callers; or does each handler or raise mark a distinct situation that callers must answer differently?",
		criteria: {
			true: "The special cases could be removed by redefining the interface or aggregating.",
			false: "Each handler or raise is needed where it is.",
		},
	},
};

/** Whether a kind is routed by triage (its packets are subject to the decision cap). */
export const isTriagedKind = (kind: string): boolean => kind in TRIAGED;

const fill = (template: string, counts: PreambleCounts): string =>
	template.replace(/\{(\w+)\}/g, (_match, key: string) => String(counts[key] ?? 0));

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** The sentence that tells a reader how much of the unit a packet shows. */
export const partialNote = (partial: PartialShown): string =>
	`Showing ${partial.shown} of ${partial.total} ${partial.unit}.`;

function triagedQuestion(
	question: TriagedQuestion,
	counts: PreambleCounts | null,
	partial: PartialShown | null,
): NoulQuestion {
	const stated =
		counts === null
			? []
			: question.clauses
					.filter((clause) => clause.always === true || (counts[clause.key] ?? 0) > 0)
					.map((clause) => fill(clause.text, counts));
	const shown = partial === null ? [] : [partialNote(partial)];
	const head =
		stated.length === 0
			? [question.intro, ...shown, capital(question.judge)]
			: [
					`Computed, do not re-judge: ${stated.join("; ")}.`,
					...shown,
					`Judge only this: ${question.judge}`,
				];
	return { type: "noul", instructions: head.join(" "), criteria: question.criteria };
}

const PASS_THROUGH_VARIABLE = "aposd.pass-through-variable";

/** A Python identifier; anything else is never put into a question (it could carry instructions). */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * Names the parameter being judged. The name is source text the excerpts already contain; a value
 * that is not a plain identifier is left out and the generic question is asked.
 */
function named(question: NoulQuestion, subject: string | null): NoulQuestion {
	if (subject === null || !IDENTIFIER.test(subject)) return question;
	return {
		...question,
		instructions: `Judge only the parameter named \`${subject}\` of the first function. ${question.instructions}`,
	};
}

export function jevQuestionsFor(
	kind: string,
	counts: PreambleCounts | null = null,
	partial: PartialShown | null = null,
	subject: string | null = null,
): { problem: NoulQuestion; evidence: NoulQuestion } | null {
	const triaged = TRIAGED[kind];
	if (triaged !== undefined)
		return { problem: triagedQuestion(triaged, counts, partial), evidence: EVIDENCE };
	const problem = PROBLEM[kind];
	if (problem === undefined) return null;
	return {
		problem: kind === PASS_THROUGH_VARIABLE ? named(problem, subject) : problem,
		evidence: EVIDENCE,
	};
}
