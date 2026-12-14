/**
 * Commit-level guards of the commit categoriser (research only): when a change that looks like a
 * fix is only a removal in disguise. Vanished defs must have been absorbed, commented-out code is
 * a removal, added behaviour is not depth, and a handler ratio helped by added code is not a fix.
 */

import {
	callersRewired,
	commentedMethods,
	commentedOut,
	isDefined,
	scanText,
} from "./commit-fix-defs.ts";
import type { SideFacts } from "./commit-fix-facts.ts";
import type { CommitInput } from "./commit-fix-types.ts";
import type { categoriseDesignFix } from "./design-fix.ts";
import { removedHandlers } from "./design-fix-handlers.ts";
import type { unitsOf } from "./survival.ts";
import { absorbingFile, classSpan, MERGE_SHARE, normalise } from "./survival-text.ts";

/**
 * Whether every vanished def was absorbed rather than merely deleted: its callers existed and now
 * call something else (same call count at each caller), or another file holds its body (as
 * `fateOfClass` requires). Deleting dead code is neither, so it is not a design fix.
 */
export function absorbed(path: string, lost: readonly string[], input: CommitInput): boolean {
	if (callersRewired(lost, input.parent, input.child, input.renames)) return true;
	const home = input.renames.get(path) ?? path;
	const spans = scanText(input.parent.get(path) ?? "").defs;
	return lost.every(
		(name) =>
			absorbingFile(
				spans.filter((d) => d.name === name).flatMap((d) => d.body),
				input.child,
				home,
			) !== null,
	);
}

export const REMOVED = (lost: readonly string[]): string =>
	`${lost.join(", ")} removed with no rewired caller or absorbing code: removal, not a design fix`;

export const COMMENTED = "its code was commented out, not rewritten: removal, not a design fix";

/** Whether a flagged child unit is a copy of something already in the parent (a move or split). */
export function copyOfParent(body: readonly string[], parent: CommitInput["parent"]): boolean {
	return absorbingFile(body, parent, "") !== null;
}

export type UnitList = ReturnType<typeof unitsOf>;

/** The lines of the class `name` in a text, or every line when it is a module unit. */
const unitText = (text: string, owner: string): string[] =>
	owner === "module" ? text.split("\n") : (classSpan(text, owner) ?? []);

/**
 * Why a unit the categoriser calls fixed is not a fix at the commit level, or null when it is. A
 * commit can improve a ratio by adding code, by commenting code out, or by deleting code nothing
 * took over; none of those is a design fix, so each fixed unit must also pass:
 * - commented out: the lost code of the file, or most of the methods the class lost, merely
 *   became comments;
 * - shallow-module (fixed or merely near the margin): the interface shrank, or the code added to the class was already in the
 *   parent elsewhere (absorbed); depth gained by new methods or lines is feature work;
 * - exception-density: the handler count itself fell (a ratio helped by added non-handler code is
 *   not a fix), and the functions that held the removed handlers were rewired or absorbed rather
 *   than deleted.
 */
export function unfixed(
	unit: UnitList[number],
	result: ReturnType<typeof categoriseDesignFix>,
	parent: SideFacts,
	child: SideFacts,
	input: CommitInput,
): string | null {
	if (result.category !== "fixed" && result.category !== "ambiguous") return null;
	const home = result.evidence.latestPath ?? input.renames.get(unit.path) ?? unit.path;
	const [before, after] = [input.parent.get(unit.path) ?? "", input.child.get(home) ?? ""];
	if (commentedOut(unitText(before, unit.owner), after, before, input.child)) return COMMENTED;
	if (unit.owner !== "module" && commentedMethods(unit.owner, before, after, input.child))
		return COMMENTED;
	if (unit.kind === "shallow-module") return shallowGrew(unit, home, parent, child, input);
	if (result.category !== "fixed") return null;
	return densityUnfixed(unit.path, home, parent, child, input);
}

/**
 * Added behaviour is not depth: the class's interface must have shrunk, or the additions must be
 * a move (the code was in another file of the parent and that file no longer holds it; a copy
 * from a file that keeps its code is not), or the class pulled complexity down: its forwarders
 * fell, its public interface did not grow, and every def it gained is private.
 */
function shallowGrew(
	unit: UnitList[number],
	home: string,
	parent: SideFacts,
	child: SideFacts,
	input: CommitInput,
): string | null {
	const was = parent.scan.shallow.find((r) => r.className === unit.owner && r.path === unit.path);
	const now = child.scan.shallow.find((r) => r.className === unit.owner && r.path === home);
	if (was === undefined || now === undefined) return null;
	const [a, b] = [was.facts, now.facts];
	const narrower = b.publicMethods <= a.publicMethods && b.interfaceParams <= a.interfaceParams;
	if (narrower && (b.publicMethods < a.publicMethods || b.interfaceParams < a.interfaceParams))
		return null;
	const old = new Set(normalise(classSpan(input.parent.get(unit.path) ?? "", unit.owner) ?? []));
	const added = normalise(classSpan(input.child.get(home) ?? "", unit.owner) ?? []).filter(
		(line) => !old.has(line),
	);
	if (added.length === 0) return null;
	const source = absorbingFile(added, withoutClass(input.parent, unit), "");
	if (source !== null && leftSource(source, added, unit, home, input)) return null;
	if (narrower && forwardersFell(a, b) && onlyPrivateAdded(unit, home, input)) return null;
	return `${unit.owner} gained ${added.length} new lines with an interface that did not shrink: added behaviour, not depth`;
}

const forwardersFell = (
	a: { passThroughMethods: number; delegatingMethods: number },
	b: { passThroughMethods: number; delegatingMethods: number },
): boolean =>
	b.passThroughMethods < a.passThroughMethods || b.delegatingMethods < a.delegatingMethods;

/** Whether the file the added lines came from no longer holds them (they moved rather than copied). */
function leftSource(
	source: string,
	added: readonly string[],
	unit: UnitList[number],
	home: string,
	input: CommitInput,
): boolean {
	const path = input.renames.get(source) ?? source;
	const text = input.child.get(path);
	if (text === undefined) return true;
	const rest = path === home ? cutClass(text, unit.owner) : text;
	return absorbingFile(added, new Map([[path, rest]]), "") === null;
}

/** Whether every def the class gained is private (a leading underscore): hidden behind its interface. */
function onlyPrivateAdded(unit: UnitList[number], home: string, input: CommitInput): boolean {
	const named = (text: string | undefined) =>
		scanText(text ?? "")
			.defs.filter((d) => d.cls === unit.owner)
			.map((d) => d.name);
	const known = new Set(named(input.parent.get(unit.path)));
	return named(input.child.get(home))
		.filter((name) => !known.has(name))
		.every((name) => name.startsWith("_"));
}

/** The text with the lines of class `owner` cut out (by line range, not by line content). */
function cutClass(text: string, owner: string): string {
	const span = scanText(text).classes.find((c) => c.name === owner);
	if (span === undefined) return text;
	return text
		.split("\n")
		.filter((_, i) => i < span.start || i >= span.end)
		.join("\n");
}

/** The parent tree with the unit's own class cut out of its file (what the class could absorb). */
function withoutClass(
	parent: CommitInput["parent"],
	unit: UnitList[number],
): CommitInput["parent"] {
	return new Map([...parent, [unit.path, cutClass(parent.get(unit.path) ?? "", unit.owner)]]);
}

function densityUnfixed(
	path: string,
	home: string,
	parent: SideFacts,
	child: SideFacts,
	input: CommitInput,
): string | null {
	const was = parent.scan.density.find((r) => r.path === path)?.facts.handlers;
	const now = child.scan.density.find((r) => r.path === home)?.facts.handlers;
	if (was !== undefined && now !== undefined && now >= was)
		return "handlers did not fall: the ratio improved only by added non-handler code";
	const handlers = removedHandlers(path, input.parent, input.child, home);
	const gone = handlers.flatMap((h) =>
		h.fn !== null && !isDefinedAnywhere(input.child, h.fn) ? [h.fn] : [],
	);
	const removed = handlers.length;
	const lost = [...new Set(gone)];
	if (removed === 0 || gone.length / removed < MERGE_SHARE || absorbed(path, lost, input))
		return null;
	return REMOVED(lost);
}

const isDefinedAnywhere = (tree: CommitInput["child"], name: string): boolean =>
	[...tree.values()].some((text) => isDefined(text, name));
