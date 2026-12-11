/**
 * Quote verification: a finding survives only if its quote is long enough to mean
 * something and is found exactly once (whitespace-insensitive) in the named file.
 * Short or repeated quotes are unverifiable, not accepted.
 */

import type { HaikuCategory } from "./categories.ts";
import type { HaikuRawFinding } from "./client.ts";
import { HAIKU_LIMITS } from "./prompt.ts";

export interface HaikuFinding {
	category: HaikuCategory;
	path: string;
	line: number;
	quote: string;
	explanation: string;
}

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Line the quote starts at, or null when the quote is too short, absent or found more than once. */
export function locateQuote(source: string, quote: string): number | null {
	const wanted = squash(quote);
	if (wanted.length < HAIKU_LIMITS.minQuoteChars) return null;
	let flat = "";
	const starts: { offset: number; line: number }[] = [];
	for (const [index, line] of source.split("\n").entries()) {
		const text = squash(line);
		if (text === "") continue;
		starts.push({ offset: flat.length, line: index + 1 });
		flat += `${text} `;
	}
	const at = flat.indexOf(wanted);
	if (at === -1 || flat.indexOf(wanted, at + 1) !== -1) return null;
	return starts.filter((entry) => entry.offset <= at).at(-1)?.line ?? null;
}

/** `files` maps the masked name sent to the model (`file-1`) to its real path and source. */
export function verify(
	files: ReadonlyMap<string, { path: string; source: string }>,
	raw: readonly HaikuRawFinding[],
): { verified: HaikuFinding[]; rejected: HaikuRawFinding[] } {
	const verified: HaikuFinding[] = [];
	const rejected: HaikuRawFinding[] = [];
	for (const finding of raw) {
		const file = files.get(finding.file);
		const line = file === undefined ? null : locateQuote(file.source, finding.quote);
		if (file === undefined || line === null) rejected.push(finding);
		else
			verified.push({
				category: finding.category,
				path: file.path,
				line,
				quote: finding.quote,
				explanation: finding.explanation,
			});
	}
	return { verified, rejected };
}
