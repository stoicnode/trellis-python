/**
 * Exception-handler evidence for the design-fix categoriser (research only): which handlers left a
 * module and whether they reappear in other files of the latest tree (a file split, not a fix).
 */

import { MERGE_SHARE, normalise, type Tree } from "./survival-text.ts";

interface HandlerRef {
	/** The `except` line and its body, normalised. */
	block: string;
	/** The function that holds it, when there is one. */
	fn: string | null;
}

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

/**
 * The handlers that left the module reappear in other files of the latest tree (a file split or
 * move, not consolidation): the removed handlers are the pin's handler multiset minus the module's
 * latest one, and one reappears when its normalised text is a handler in another file or its
 * function name is defined in another file. At least `MERGE_SHARE` of them must reappear.
 */
export function handlersRelocated(
	path: string,
	pin: Tree,
	latest: Tree,
	home: string | null,
): boolean {
	const here = home ?? path;
	const left = new Map<string, HandlerRef[]>();
	for (const h of handlersOf(pin.get(path) ?? ""))
		left.set(h.block, [...(left.get(h.block) ?? []), h]);
	for (const h of handlersOf(latest.get(here) ?? "")) left.get(h.block)?.pop();
	const removed = [...left.values()].flat();
	if (removed.length === 0) return false;
	const blocks = new Set<string>();
	const defined = new Set<string>();
	for (const [path, text] of latest) {
		if (path === here) continue;
		for (const h of handlersOf(text)) blocks.add(h.block);
		for (const m of text.matchAll(/^\s*(?:async\s+)?def\s+(\w+)/gm)) defined.add(m[1] ?? "");
	}
	const moved = removed.filter((h) => blocks.has(h.block) || (h.fn !== null && defined.has(h.fn)));
	return moved.length / removed.length >= MERGE_SHARE;
}
