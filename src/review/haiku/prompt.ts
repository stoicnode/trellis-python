/**
 * Haiku stage prompts and response contract. The categories are the judgment-heavy
 * APOSD questions the deterministic rules cannot answer. Wording is part of the
 * rubric: changing it changes {@link HAIKU_RUBRIC_VERSION}. Files are named
 * `file-1`, `file-2`; real paths are never sent.
 */
import { HAIKU_CATEGORIES } from "./categories.ts";

export { HAIKU_CATEGORIES, type HaikuCategory } from "./categories.ts";

export const HAIKU_MODEL = "z-ai/glm-5.3-flash";
export const HAIKU_RUBRIC_VERSION = "trellis-aposd-haiku-v3";
export const HAIKU_LIMITS = {
	maxInputTokens: 60_000,
	/** Characters per token used to bound a packet before sending (conservative for code). */
	charsPerToken: 3,
	/** Includes any reasoning tokens the model spends. */
	maxOutputTokens: 8000,
	maxFiles: 5,
	/** Extra modules without any finding, swept only when the caller opts in. */
	maxUnflagged: 2,
	/** Stop sending once the reported spend passes this many US dollars. */
	maxCostUsd: 0.05,
	/** Upper-bound prices (USD per million tokens) used only when OpenRouter reports no cost. */
	estimatePerMillion: { input: 0.1, output: 0.5 },
	maxRefills: 1,
	maxPairs: 3,
	minQuoteChars: 12,
	timeoutMs: 120_000,
} as const;

export const SWEEP_SYSTEM = `You review one Python module for design problems from "A Philosophy of Software Design". Report only clear cases in these categories:
- information-leakage: the same design decision (a format, protocol, ordering or assumption) is encoded in more than one place, so changing it means editing several.
- temporal-decomposition: the structure follows the order operations happen in (read, then parse, then write) instead of the knowledge each part should hide.
- special-general-mixture: general-purpose code contains special-case logic for one caller or one situation, or a special-purpose class mixes in general machinery.
- design-it-twice: the module's main abstraction has an evident alternative design that would give a simpler interface; name it in one sentence.
Rules: every finding must quote the exact lines from the source that show the problem, copied character for character (one to six consecutive lines, at least a full statement), and name the file it comes from. If you are not sure, report nothing. Do not comment on style, naming or formatting.`;

export const PAIR_SYSTEM = `You review two Python modules that changed together in many commits although neither imports the other, from "A Philosophy of Software Design". Decide whether one design decision (a data format, protocol, ordering, naming scheme or assumption) is encoded in both, so that changing it means editing both: information leakage. Report only a clear case, as category information-leakage, with one finding per leaked decision. Each finding must quote the exact lines in each module that encode the decision, copied character for character, and name the file the quote comes from (give one finding entry per quote). If the modules merely share a topic or you are not sure, report nothing.`;

export const RESPONSE_SCHEMA = {
	type: "object",
	properties: {
		findings: {
			type: "array",
			items: {
				type: "object",
				properties: {
					category: { type: "string", enum: [...HAIKU_CATEGORIES] },
					file: { type: "string" },
					quote: { type: "string" },
					explanation: { type: "string" },
				},
				required: ["category", "file", "quote", "explanation"],
				additionalProperties: false,
			},
		},
	},
	required: ["findings"],
	additionalProperties: false,
} as const;

export interface PromptFile {
	name: string;
	source: string;
}

/** The files first (the cacheable block), then the instruction that varies. */
export function filesBlock(files: readonly PromptFile[]): string {
	return files.map((f) => `<file name="${f.name}">\n${f.source}\n</file>`).join("\n");
}

export function sweepInstruction(): string {
	return "Review the module above and report design findings as JSON.";
}

export function pairInstruction(sharedCommits: number, degreePercent: number): string {
	return `These two files changed together in ${sharedCommits} commits (${degreePercent}% coupling) and neither imports the other. Is a design decision encoded in both? Report as JSON.`;
}

export function refillInstruction(
	bad: readonly { category: string; explanation: string }[],
): string {
	const list = bad.map((f, i) => `${i + 1}. [${f.category}] ${f.explanation}`).join("\n");
	return `These findings quoted text that is not found exactly once in the named file. For each one that is real, return it again with a quote copied exactly from the source (long enough to appear once); drop it otherwise:\n${list}`;
}
