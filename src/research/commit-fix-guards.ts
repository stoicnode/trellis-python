/**
 * Commit-level guards of the commit categoriser (research only): when a change that looks like a
 * fix is only a removal in disguise. Vanished defs must have been absorbed, commented-out code is
 * a removal, added behaviour is not depth, and a handler ratio helped by added code is not a fix.
 */

import { callersRewired, commentedOut, isDefined, scanText } from "./commit-fix-defs.ts";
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
 * - commented out: the lost code of the file merely became comments;
 * - shallow-module: the interface shrank, or the code added to the class was already in the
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
	if (commentedOut(unitText(before, unit.owner), after)) return COMMENTED;
	if (result.category !== "fixed") return null;
	if (unit.kind === "shallow-module") return shallowGrew(unit, home, parent, child, input);
	return densityUnfixed(unit.path, home, parent, child, input);
}

/** Added behaviour is not depth: the class's interface must have shrunk, or the additions be absorbed. */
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
	const shrunk =
		b.publicMethods <= a.publicMethods &&
		b.interfaceParams <= a.interfaceParams &&
		(b.publicMethods < a.publicMethods || b.interfaceParams < a.interfaceParams);
	if (shrunk) return null;
	const old = new Set(normalise(classSpan(input.parent.get(unit.path) ?? "", unit.owner) ?? []));
	const added = normalise(classSpan(input.child.get(home) ?? "", unit.owner) ?? []).filter(
		(line) => !old.has(line),
	);
	if (added.length === 0 || copyOfParent(added, withoutClass(input.parent, unit))) return null;
	return `${unit.owner} gained ${added.length} new lines with an interface that did not shrink: added behaviour, not depth`;
}

/** The parent tree with the unit's own class cut out of its file (what the class could absorb). */
function withoutClass(
	parent: CommitInput["parent"],
	unit: UnitList[number],
): CommitInput["parent"] {
	const span = classSpan(parent.get(unit.path) ?? "", unit.owner) ?? [];
	const text = (parent.get(unit.path) ?? "").split("\n").filter((l) => !span.includes(l));
	return new Map([...parent, [unit.path, text.join("\n")]]);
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
	const gone = removedHandlers(path, input.parent, input.child, home).flatMap((h) =>
		h.fn !== null && !isDefinedAnywhere(input.child, h.fn) ? [h.fn] : [],
	);
	const removed = removedHandlers(path, input.parent, input.child, home).length;
	const lost = [...new Set(gone)];
	if (removed === 0 || gone.length / removed < MERGE_SHARE || absorbed(path, lost, input))
		return null;
	return REMOVED(lost);
}

const isDefinedAnywhere = (tree: CommitInput["child"], name: string): boolean =>
	[...tree.values()].some((text) => isDefined(text, name));
