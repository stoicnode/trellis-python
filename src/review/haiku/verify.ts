/** Quote verification: a finding survives only if its quote is in the source; it is then located by line. */
import type { HaikuCategory, HaikuRawFinding } from "./prompt.ts";

export interface HaikuFinding {
	category: HaikuCategory;
	path: string;
	line: number;
	quote: string;
	explanation: string;
}

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Line the quote starts at (whitespace-insensitive), or null when the quote is not in the source. */
export function locateQuote(source: string, quote: string): number | null {
	const wanted = squash(quote);
	if (wanted === "") return null;
	let flat = "";
	const starts: { offset: number; line: number }[] = [];
	for (const [index, line] of source.split("\n").entries()) {
		const text = squash(line);
		if (text === "") continue;
		starts.push({ offset: flat.length, line: index + 1 });
		flat += `${text} `;
	}
	const at = flat.indexOf(wanted);
	if (at === -1) return null;
	return starts.filter((entry) => entry.offset <= at).at(-1)?.line ?? null;
}

export function verify(
	path: string,
	source: string,
	raw: readonly HaikuRawFinding[],
): { verified: HaikuFinding[]; rejected: HaikuRawFinding[] } {
	const verified: HaikuFinding[] = [];
	const rejected: HaikuRawFinding[] = [];
	for (const finding of raw) {
		const line = locateQuote(source, finding.quote);
		if (line === null) rejected.push(finding);
		else
			verified.push({
				category: finding.category,
				path,
				line,
				quote: finding.quote,
				explanation: finding.explanation,
			});
	}
	return { verified, rejected };
}
