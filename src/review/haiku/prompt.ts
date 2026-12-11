/**
 * Haiku stage prompt and response contract. The four categories are the
 * judgment-heavy APOSD questions the deterministic rules cannot answer. The
 * wording is part of the rubric: changing it changes {@link HAIKU_RUBRIC_VERSION}.
 */
import { z } from "zod";

export const HAIKU_MODEL = "claude-haiku-5-5";
export const HAIKU_RUBRIC_VERSION = "trellis-aposd-haiku-v1";
export const HAIKU_LIMITS = {
	maxInputTokens: 60_000,
	/** Characters per token used to bound a packet before sending (conservative for code). */
	charsPerToken: 3,
	maxOutputTokens: 1500,
	maxFiles: 5,
	maxRefills: 1,
} as const;

export const HAIKU_CATEGORIES = [
	"information-leakage",
	"temporal-decomposition",
	"special-general-mixture",
	"design-it-twice",
] as const;
export type HaikuCategory = (typeof HAIKU_CATEGORIES)[number];

export const SYSTEM_PROMPT = `You review one Python module for design problems from "A Philosophy of Software Design". Report only clear cases in these categories:
- information-leakage: the same design decision (a format, protocol, ordering or assumption) is encoded in more than one place, so changing it means editing several.
- temporal-decomposition: the structure follows the order operations happen in (read, then parse, then write) instead of the knowledge each part should hide.
- special-general-mixture: general-purpose code contains special-case logic for one caller or one situation, or a special-purpose class mixes in general machinery.
- design-it-twice: the module's main abstraction has an evident alternative design that would give a simpler interface; name it in one sentence.
Rules: every finding must quote the exact lines from the source that show the problem, copied character for character (one to six consecutive lines). If you are not sure, report nothing. Do not comment on style, naming or formatting. Answer with JSON only: {"findings":[{"category":"<one of the four>","quote":"<exact source text>","explanation":"<one or two sentences>"}]}`;

export const responseSchema = z.object({
	findings: z.array(
		z.object({
			category: z.enum(HAIKU_CATEGORIES),
			quote: z.string().min(1),
			explanation: z.string().min(1),
		}),
	),
});
export type HaikuRawFinding = z.infer<typeof responseSchema>["findings"][number];

export function userPrompt(path: string, source: string): string {
	return `Module ${path}:\n<source>\n${source}\n</source>`;
}

export function refillPrompt(
	path: string,
	source: string,
	bad: readonly HaikuRawFinding[],
): string {
	const list = bad.map((f, i) => `${i + 1}. [${f.category}] ${f.explanation}`).join("\n");
	return `${userPrompt(path, source)}\n\nThese findings quoted text that is not in the source. For each one that is real, return it again with a quote copied exactly from the source; drop it otherwise:\n${list}`;
}
