/** The code a model sees for a triaged unit: whole class when small, else its defining parts. */
import type { CallableFact } from "../python/aposd-facts.ts";
import type { ClassScope, PassThrough } from "./aposd-pass-through.ts";
import { type LineSpan, lineSpan, type PacketSpans, APOSD_THRESHOLDS as T } from "./aposd-types.ts";

const spanOf = (fn: CallableFact): LineSpan => lineSpan(fn.range);

const byLine = (a: LineSpan, b: LineSpan): number => a.startLine - b.startLine;

function charsIn(text: string, from: number, to: number): number {
	return text
		.split("\n")
		.slice(from - 1, to)
		.reduce((total, line) => total + line.length + 1, 0);
}

/** The whole class when it fits a packet, else its header, `__init__` and the largest real methods. */
export function shallowSpans(scope: ClassScope, pass: readonly PassThrough[]): PacketSpans {
	const { cls, members } = scope;
	const whole = lineSpan(cls.range);
	if (charsIn(scope.file.file.text ?? "", whole.startLine, whole.endLine) <= T.triageClassChars)
		return { spans: [whole], partial: null };
	const ordered = [...members].sort((a, b) => a.range.start.line - b.range.start.line);
	const init = ordered.find((fn) => fn.name === "__init__");
	const first = ordered[0];
	const spans: LineSpan[] = [];
	if (init !== undefined && init === first)
		spans.push({ startLine: whole.startLine, endLine: init.range.end.line });
	else {
		spans.push({
			startLine: whole.startLine,
			endLine: Math.max(whole.startLine, (first?.range.start.line ?? whole.startLine + 1) - 1),
		});
		if (init !== undefined) spans.push(spanOf(init));
	}
	const forwarded = new Set(pass.map((pt) => pt.fn));
	const largest = scope.interface
		.filter((fn) => !forwarded.has(fn))
		.sort((a, b) => b.sloc - a.sloc || a.range.start.line - b.range.start.line)
		.slice(0, Math.min(3, T.triageMaxSpans - spans.length));
	return {
		spans: [...spans, ...largest.map(spanOf)].sort(byLine),
		partial: { shown: largest.length, total: scope.interface.length, unit: "public methods" },
	};
}
