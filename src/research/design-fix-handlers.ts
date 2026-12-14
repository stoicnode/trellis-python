/**
 * Exception-handler evidence for the design-fix categoriser (research only): which handlers left a
 * module and whether they reappear in other files of the latest tree (a file split, not a fix).
 */

import { MERGE_SHARE, normalise, type Tree } from "./survival-text.ts";

export interface HandlerRef {
	/** The `except` line and its body, normalised. */
	block: string;
	/** The function that holds it, when there is one. */
	fn: string | null;
}

const DEF = /^\s*(?:async\s+)?def\s+(\w+)/gm;

const indentOf = (line: string): number => (line.match(/^\s*/)?.[0] ?? "").length;

/** The name of the function whose body holds line `at` (a `def` indented less than the line). */
function enclosingFunction(lines: readonly string[], at: number): string | null {
	const indent = indentOf(lines[at] ?? "");
	for (let i = at - 1; i >= 0; i--) {
		const def = (lines[i] ?? "").match(/^(\s*)(?:async\s+)?def\s+(\w+)/);
		if (def !== null && (def[1] ?? "").length < indent) return def[2] ?? null;
	}
	return null;
}

/** Every `except` handler of a module with its normalised text and enclosing function. */
function handlersOf(text: string): HandlerRef[] {
	const lines = text.split("\n");
	return lines.flatMap((line, at) => {
		if (!/^\s*except\b/.test(line)) return [];
		let end = at + 1;
		while (end < lines.length) {
			const next = lines[end] ?? "";
			if (next.trim() !== "" && indentOf(next) <= indentOf(line)) break;
			end++;
		}
		return [
			{ block: normalise(lines.slice(at, end)).join("\n"), fn: enclosingFunction(lines, at) },
		];
	});
}

/** Names of the functions defined in the files of a tree that pass `keep`. */
function definedNames(tree: Tree, keep: (file: string) => boolean): Set<string> {
	const names = new Set<string>();
	for (const [file, text] of tree)
		if (keep(file)) for (const m of text.matchAll(DEF)) names.add(m[1] ?? "");
	return names;
}

/**
 * The handlers that left a module: the pin's handler multiset minus the latest one at its home. A
 * handler is read from `except` code lines only, so text that became a comment never counts as
 * still there.
 */
export function removedHandlers(
	path: string,
	pin: Tree,
	latest: Tree,
	home: string | null,
): HandlerRef[] {
	const left = new Map<string, HandlerRef[]>();
	for (const h of handlersOf(pin.get(path) ?? ""))
		left.set(h.block, [...(left.get(h.block) ?? []), h]);
	for (const h of handlersOf(latest.get(home ?? path) ?? "")) left.get(h.block)?.pop();
	return [...left.values()].flat();
}

/**
 * The handlers that left the module reappear in other files of the latest tree (a file split or
 * move, not consolidation): the removed handlers are the pin's handler multiset minus the module's
 * latest one, and one reappears when its normalised text is a handler in another file or its
 * function name is defined in another file of the latest tree and in no other file of the pin (a
 * name both trees already define elsewhere, like `run` or `__init__`, shows no move). At least `MERGE_SHARE` of them must reappear.
 */
export function handlersRelocated(
	path: string,
	pin: Tree,
	latest: Tree,
	home: string | null,
): boolean {
	const here = home ?? path;
	const removed = removedHandlers(path, pin, latest, home);
	if (removed.length === 0) return false;
	const blocks = new Set<string>();
	const defined = definedNames(latest, (file) => file !== here);
	for (const [file, text] of latest)
		if (file !== here) for (const h of handlersOf(text)) blocks.add(h.block);
	const atPin = definedNames(pin, (file) => file !== path);
	const named = (h: HandlerRef) => h.fn !== null && defined.has(h.fn) && !atPin.has(h.fn);
	const moved = removed.filter((h) => blocks.has(h.block) || named(h));
	return moved.length / removed.length >= MERGE_SHARE;
}
