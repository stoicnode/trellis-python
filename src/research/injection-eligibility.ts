/** Skip rules and header scanning for the pass-through-method injector (research only). */
import type { CallableFact, ClassFact } from "../python/aposd-facts.ts";

/** What the hazard rules need from a parsed file. */
export interface HazardContext {
	lines: string[];
	/** `ownerKey`s of callables that start with a docstring. */
	documented: Set<string>;
}

const ABSTRACT_BASE = /\b(Protocol|ABC|ABCMeta)\b|Abstract|Interface/;
const FRAME_SENSITIVE = /stacklevel|_getframe|\binspect\.|currentframe/;
const PLAIN_DEFAULT =
	/^(?:None|True|False|-?\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_]\w*)$/;

/** A line with string literals and comments blanked, so bracket counting ignores their contents. */
function codeOnly(line: string): string {
	return line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/#.*$/, "");
}

/** Last line (0-based) of the def header starting at `startLine`, or null when the body shares it. */
export function headerEnd(lines: readonly string[], startLine: number): number | null {
	let depth = 0;
	for (let i = startLine; i < lines.length; i++) {
		const code = codeOnly(lines[i] ?? "");
		depth += (code.match(/[([{]/g)?.length ?? 0) - (code.match(/[)\]}]/g)?.length ?? 0);
		if (depth === 0 && /\)\s*(->.*)?:\s*$/.test(code)) return i;
		if (depth < 0 || (depth === 0 && i > startLine + 50)) return null;
	}
	return null;
}

/** `text` with string-literal contents blanked to `_` (same length), so scans ignore them. */
function maskStrings(text: string): string {
	return text.replace(
		/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
		(m) => `${m[0]}${"_".repeat(m.length - 2)}${m[0]}`,
	);
}

/** Offsets of `target` characters at bracket depth 0 of `masked`. */
function topLevelOffsets(masked: string, target: string): number[] {
	const found: number[] = [];
	let depth = 0;
	for (let i = 0; i < masked.length; i++) {
		const ch = masked[i] ?? "";
		if ("([{".includes(ch)) depth++;
		else if (")]}".includes(ch)) depth--;
		else if (ch === target && depth === 0 && masked[i + 1] !== "=") found.push(i);
	}
	return found;
}

/** Whether every parameter default in a `def` header is a literal or a plain name. */
export function defaultsArePlain(header: string): boolean {
	const open = header.indexOf("(");
	const close = header.lastIndexOf(")");
	if (open < 0 || close < open) return false;
	const text = header.slice(open + 1, close);
	const masked = maskStrings(text);
	const cuts = [-1, ...topLevelOffsets(masked, ","), text.length];
	return cuts.slice(1).every((end, k) => {
		const from = (cuts[k] ?? -1) + 1;
		const eq = topLevelOffsets(masked.slice(from, end), "=")[0];
		return eq === undefined || PLAIN_DEFAULT.test(text.slice(from + eq + 1, end).trim());
	});
}

/** Why renaming `fn` could change behaviour (a skip rule), or null when it looks safe. */
export function renameHazard(
	parsed: HazardContext,
	source: string,
	fn: CallableFact,
	cls: ClassFact,
	header: string,
): string | null {
	const name = fn.name;
	const body = parsed.lines.slice(fn.range.start.line - 1, fn.range.end.line).join("\n");
	const classBody = parsed.lines.slice(cls.range.start.line - 1, cls.range.end.line).join("\n");
	if (parsed.documented.has(fn.ownerKey)) return "documented";
	if (!defaultsArePlain(header)) return "non-literal default";
	if (body.includes(`self.${name}(`)) return "recursive";
	if (cls.metaclass !== null || cls.bases.some((b) => ABSTRACT_BASE.test(b)))
		return "abstract base";
	if (new RegExp(`(?<!\\bself)(?<!super\\(\\))\\.${name}\\b`).test(source))
		return "external attribute use";
	if (new RegExp(`(?<![.\\w])${name}\\b`).test(classBody.replace(`def ${name}`, "def ")))
		return "bare reference";
	if (FRAME_SENSITIVE.test(body)) return "frame-sensitive";
	return null;
}
