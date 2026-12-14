/**
 * Textual def, class and call-site reading shared by the commit categoriser's absorption guard and
 * its WHAT labels (research only). Defs are keyed by their enclosing class as well as their name, so
 * two `__init__`s of different classes never read as one def. This is text, not a parser: it is
 * exactly as exact as the rules that use it say they are.
 */

import { absorbedInHome, classSpan, MERGE_SHARE, normalise, type Tree } from "./survival-text.ts";

export interface DefSpan {
	name: string;
	/** Innermost enclosing class name, or null for a module-level (or function-local) def. */
	cls: string | null;
	indent: number;
	/** Zero-based header line and the line after the last body line. */
	start: number;
	end: number;
	/** Parameter names (self and cls excluded). */
	params: string[];
	/** Normalised body lines (header excluded). */
	body: string[];
}

interface ClassSpan {
	name: string;
	indent: number;
	start: number;
	end: number;
}

const HEADER =
	/^([ \t]*)(?:(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(([^)]*)\)[^:\n]*:|class[ \t]+(\w+))/gm;

const paramName = (raw: string): string =>
	raw.trim().replace(/^\*+/, "").split(/[:=]/)[0]?.trim() ?? "";

const indentOf = (line: string): number => (line.match(/^[ \t]*/)?.[0] ?? "").length;

/** The line after the last line of the block whose body starts at `from`. */
function blockEnd(lines: readonly string[], from: number, indent: number): number {
	let end = from;
	while (end < lines.length) {
		const line = lines[end] ?? "";
		if (line.trim() !== "" && indentOf(line) <= indent) break;
		end++;
	}
	return end;
}

export interface Scanned {
	defs: DefSpan[];
	classes: ClassSpan[];
}

/** Every def and class header of a module with its span and, for a def, its class and body. */
export function scanText(text: string): Scanned {
	const lines = text.split("\n");
	const starts: number[] = [];
	let at = 0;
	for (const line of lines) {
		starts.push(at);
		at += line.length + 1;
	}
	const lineOf = (index: number): number => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const mid = Math.ceil((low + high) / 2);
			if ((starts[mid] ?? 0) <= index) low = mid;
			else high = mid - 1;
		}
		return low;
	};
	const defs: DefSpan[] = [];
	const classes: ClassSpan[] = [];
	for (const m of text.matchAll(HEADER)) {
		const start = lineOf(m.index);
		const indent = (m[1] ?? "").length;
		const end = blockEnd(lines, lineOf(m.index + m[0].length - 1) + 1, indent);
		if (m[4] !== undefined) {
			classes.push({ name: m[4], indent, start, end });
			continue;
		}
		defs.push({
			name: m[2] ?? "",
			cls: null,
			indent,
			start,
			end,
			params: (m[3] ?? "")
				.split(",")
				.map(paramName)
				.filter((p) => p !== "" && p !== "self" && p !== "cls"),
			body: normalise(lines.slice(lineOf(m.index + m[0].length - 1) + 1, end)),
		});
	}
	for (const d of defs) {
		const owner = classes
			.filter((c) => c.start < d.start && d.start < c.end && c.indent < d.indent)
			.sort((a, b) => b.start - a.start)[0];
		d.cls = owner?.name ?? null;
	}
	return { defs, classes };
}

/** The def named `name` (in class `cls` when given) exists in the text. */
export function isDefined(text: string, name: string, cls: string | null = null): boolean {
	return scanText(text).defs.some((d) => d.name === name && (cls === null || d.cls === cls));
}

/** The name of the innermost def holding the one-based `line`, or null at module level. */
export function enclosingDef(text: string, line: number): string | null {
	const at = line - 1;
	const inner = scanText(text)
		.defs.filter((d) => d.start <= at && at < d.end)
		.sort((a, b) => b.start - a.start)[0];
	return inner?.name ?? null;
}

/** Where a call sits: inside a def (by name and class), or at module level (null). */
export type Region = { name: string; cls: string | null } | null;

const CALL = /[A-Za-z_][\w.]*\(/g;
const callsIn = (lines: readonly string[]): number =>
	lines.reduce(
		(n, line) => n + (line.trimStart().startsWith("#") ? 0 : (line.match(CALL)?.length ?? 0)),
		0,
	);

/** Call expressions in a region of the text, or null when that region does not exist. */
export function regionCalls(text: string | undefined, region: Region): number | null {
	if (text === undefined) return null;
	const lines = text.split("\n");
	const { defs } = scanText(text);
	if (region === null) {
		const inside = (i: number) => defs.some((d) => d.start <= i && i < d.end);
		return callsIn(lines.filter((_, i) => !inside(i)));
	}
	const found = defs.filter((d) => d.name === region.name && d.cls === region.cls);
	if (found.length === 0) return null;
	return Math.max(...found.map((d) => callsIn(lines.slice(d.start + 1, d.end))));
}

export interface CallSite {
	path: string;
	region: Region;
}

/** Call sites of `name( ` outside any def of that name (its own body and header are not callers). */
export function callSites(tree: Tree, name: string): CallSite[] {
	const pattern = new RegExp(`(?<!\\bdef[ \\t]+)\\b${name.replace(/\W/g, "")}\\(`);
	const sites: CallSite[] = [];
	for (const [path, text] of tree) {
		const lines = text.split("\n");
		const { defs } = scanText(text);
		lines.forEach((line, i) => {
			if (line.trimStart().startsWith("#") || !pattern.test(line)) return;
			const holders = defs
				.filter((d) => d.start <= i && i < d.end)
				.sort((a, b) => b.start - a.start);
			if (holders.some((d) => d.name === name)) return;
			const inner = holders[0];
			sites.push({
				path,
				region: inner === undefined ? null : { name: inner.name, cls: inner.cls },
			});
		});
	}
	return sites;
}

/**
 * Whether the callers of a group of vanished defs were rewritten rather than deleted. Calls made
 * from inside the group itself (a chain collapsed together) are not callers; at least one outside
 * caller must exist, and each must still exist in the child with at least as many call
 * expressions as before (the call now goes elsewhere). False when nothing outside called the
 * group, so deleting dead code is never absorbed.
 */
export function callersRewired(
	names: readonly string[],
	parent: Tree,
	child: Tree,
	renames: ReadonlyMap<string, string>,
): boolean {
	const sites = names
		.flatMap((name) => callSites(parent, name))
		.filter((s) => s.region === null || !names.includes(s.region.name));
	if (sites.length === 0) return false;
	return sites.every((s) => {
		const before = regionCalls(parent.get(s.path), s.region);
		const after = regionCalls(child.get(renames.get(s.path) ?? s.path), s.region);
		return before !== null && after !== null && after >= before;
	});
}

/** Whether a caller of `name` survives in the child (its region still exists). */
export function someCallerSurvives(
	name: string,
	parent: Tree,
	child: Tree,
	renames: ReadonlyMap<string, string>,
): boolean {
	return callSites(parent, name).some(
		(s) => regionCalls(child.get(renames.get(s.path) ?? s.path), s.region) !== null,
	);
}

/** What became of a class that is gone from its home file: inlined into that file, or renamed there. */
export function classInHome(
	parent: Tree,
	child: Tree,
	renames: ReadonlyMap<string, string>,
	path: string,
	name: string,
): "inlined" | "renamed" | null {
	const before = classSpan(parent.get(path) ?? "", name);
	const text = child.get(renames.get(path) ?? path);
	if (before === null || text === undefined || classSpan(text, name) !== null) return null;
	const body = new Set(normalise(before));
	const known = new Set(scanText(parent.get(path) ?? "").classes.map((c) => c.name));
	const renamed = scanText(text).classes.some((c) => {
		if (known.has(c.name)) return false;
		const there = new Set(normalise(classSpan(text, c.name) ?? []));
		let hit = 0;
		for (const line of body) if (there.has(line)) hit++;
		return body.size > 0 && hit / body.size >= MERGE_SHARE;
	});
	if (renamed) return "renamed";
	return absorbedInHome(before, text) ? "inlined" : null;
}

/** The text of a comment line without its `#` marks, whitespace squeezed (null for a code line). */
const commentText = (line: string): string | null => {
	const t = line.trim();
	return t.startsWith("#") ? t.replace(/^#+\s*/, "").replace(/\s+/g, " ") : null;
};

const PY_KEYWORDS = new Set(
	"and as assert async await break class continue def del elif else except finally for from global if import in is lambda None nonlocal not or pass raise return try while with yield True False".split(
		" ",
	),
);

/** A line with every name but the Python keywords masked: what stays when a variable is renamed. */
export const skeleton = (line: string): string =>
	line.replace(/[A-Za-z_]\w*/g, (w) => (PY_KEYWORDS.has(w) ? w : "_"));

const tally = (lines: readonly string[]): Map<string, number> =>
	lines.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());

/** The comment texts of `after` that are new there (absent from the parent's version of the file). */
function newComments(after: string, parentText: string): Set<string> {
	const old = new Set(parentText.split("\n").flatMap((l) => commentText(l) ?? []));
	return new Set(
		after
			.split("\n")
			.flatMap((l) => commentText(l) ?? [])
			.filter((c) => !old.has(c)),
	);
}

/**
 * Whether the code of `before` merely became comments. Lines that are code anywhere in the child
 * tree were moved or kept, not commented out; only comment lines that are new in the child's file
 * (absent from `parentText`, the parent's version of it) count as the commented copy. At least
 * `MERGE_SHARE` of the normalised code lines of `before` must have vanished (no other file holds
 * them and this file holds fewer copies than before: a handler repeated in three places and
 * commented out in two still leaves one) and reappear as such new comment text, exactly or up to the names in the line (code
 * is often edited while it is commented out: `flat_input` becomes `flat_output` in the comment).
 * Commenting code out removes it from the program and adds nothing, so it is a removal, never a
 * consolidation or an absorption.
 */
export function commentedOut(
	before: readonly string[],
	after: string,
	parentText: string,
	child: Tree,
): boolean {
	const comments = newComments(after, parentText);
	const masked = new Set([...comments].map(skeleton));
	const elsewhere = new Set(
		[...child.values()].flatMap((text) => (text === after ? [] : normalise(text.split("\n")))),
	);
	const [was, now] = [
		tally(normalise(parentText.split("\n"))),
		tally(normalise(after.split("\n"))),
	];
	const all = normalise(before);
	const lost = all.filter(
		(line) =>
			!elsewhere.has(line) &&
			(now.get(line) ?? 0) < (was.get(line) ?? 0) &&
			(comments.has(line) || masked.has(skeleton(line))),
	);
	return all.length > 0 && lost.length / all.length >= MERGE_SHARE;
}

/**
 * Whether the methods a class lost were mostly commented out: of the defs of class `owner` that
 * no longer exist as code anywhere in the child, at least `MERGE_SHARE` reappear as new `def`
 * comments in the class's file. A class can shed an interface by commenting its methods out while
 * the rest of its text is rewritten, so the line share of {@link commentedOut} stays low.
 */
export function commentedMethods(
	owner: string,
	parentText: string,
	after: string,
	child: Tree,
): boolean {
	const kept = new Set(
		[...child.values()].flatMap((t) =>
			scanText(t)
				.defs.filter((d) => d.cls === owner)
				.map((d) => d.name),
		),
	);
	const gone = scanText(parentText).defs.filter((d) => d.cls === owner && !kept.has(d.name));
	const comments = newComments(after, parentText);
	const hit = gone.filter((d) =>
		[...comments].some((c) => new RegExp(`^(?:async )?def ${d.name}\\(`).test(c)),
	);
	return hit.length > 0 && hit.length / gone.length >= MERGE_SHARE;
}
