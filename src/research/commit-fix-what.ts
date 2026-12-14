/**
 * The cheap WHAT label of a commit (research only): a handful of refactoring types read from the
 * parent and child text of the touched files, named as the ActRef taxonomy names them. This is not
 * a refactoring detector: each label is one narrow textual rule and a commit may carry none.
 */

import {
	callersRewired,
	callSites,
	classInHome,
	type DefSpan,
	scanText,
	someCallerSurvives,
} from "./commit-fix-defs.ts";
import type { CommitInput } from "./commit-fix-types.ts";
import { normalisedContent } from "./design-fix.ts";
import { classifyUnit, classSpan, MERGE_SHARE, normalise, type Tree } from "./survival-text.ts";

const calls = (tree: Tree, name: string): number =>
	[...tree.values()].reduce(
		(n, text) => n + (text.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0),
		0,
	);

const all = (tree: Tree): DefSpan[] => [...tree.values()].flatMap((text) => scanText(text).defs);
const names = (defs: readonly DefSpan[]): Set<string> => new Set(defs.map((d) => d.name));

const mask = (lines: readonly string[], name: string): string =>
	lines.map((line) => line.replace(new RegExp(`\\b${name}\\b`, "g"), "$N")).join("\n");

/** Defs of one file keyed by class and name; a key held by several defs (overloads) is dropped. */
function keyed(text: string): Map<string, DefSpan> {
	const seen = new Map<string, DefSpan[]>();
	for (const d of scanText(text).defs) {
		const key = `${d.cls ?? ""}\0${d.name}`;
		seen.set(key, [...(seen.get(key) ?? []), d]);
	}
	return new Map(
		[...seen].flatMap(([k, v]) => (v.length === 1 && v[0] ? [[k, v[0]] as const] : [])),
	);
}

/** The same def (class and name) at both versions lost a parameter and gained none. */
function removeParameter(input: CommitInput): boolean {
	return [...input.parent].some(([path, text]) => {
		const childText = input.child.get(input.renames.get(path) ?? path);
		if (childText === undefined) return false;
		const after = keyed(childText);
		return [...keyed(text)].some(([key, d]) => {
			const a = after.get(key);
			return (
				a !== undefined &&
				a.params.length < d.params.length &&
				a.params.every((p) => d.params.includes(p))
			);
		});
	});
}

/**
 * Methods whose definition vanished while their callers (not their own forwarding body) live on
 * and no longer mention them, or still make as many calls as before (the call now goes elsewhere).
 */
function inlineMethod(input: CommitInput, before: DefSpan[], after: DefSpan[]): boolean {
	const kept = names(after);
	return before.some(
		(d) =>
			!kept.has(d.name) &&
			d.body.length > 0 &&
			callSites(input.parent, d.name).length > 0 &&
			someCallerSurvives(d.name, input.parent, input.child, input.renames) &&
			(callSites(input.child, d.name).length === 0 ||
				callersRewired([d.name], input.parent, input.child, input.renames)),
	);
}

function renameMethod(before: DefSpan[], after: DefSpan[]): boolean {
	const old = names(before);
	const fresh = after.filter((d) => !old.has(d.name) && d.body.length > 0);
	const kept = names(after);
	return before.some(
		(d) =>
			!kept.has(d.name) &&
			fresh.some((a) => mask(a.body, a.name) === mask(d.body, d.name) && a.name !== d.name),
	);
}

function extractMethod(input: CommitInput, before: DefSpan[], after: DefSpan[]): boolean {
	const old = names(before);
	const parentLines = new Set(normalise([...input.parent.values()].join("\n").split("\n")));
	return after.some((d) => {
		if (old.has(d.name) || d.body.length < 2 || calls(input.child, d.name) < 2) return false;
		return d.body.filter((line) => parentLines.has(line)).length / d.body.length >= 0.8;
	});
}

const classNames = (tree: Tree): Set<string> =>
	new Set(
		[...tree.values()].flatMap((t) =>
			[...t.matchAll(/^\s*class\s+(\w+)/gm)].map((m) => m[1] ?? ""),
		),
	);

const classBody = (tree: Tree, name: string): string[] =>
	normalise([...tree.values()].flatMap((t) => classSpan(t, name) ?? []));

/** The class-level labels: a class that vanished, was renamed, or moved to another file. */
function classLabels(input: CommitInput): string[] {
	const out: string[] = [];
	const now = classNames(input.child);
	const fresh = [...now].filter((n) => !classNames(input.parent).has(n));
	for (const name of classNames(input.parent)) {
		if (now.has(name)) continue;
		const body = new Set(classBody(input.parent, name).map((l) => l.replace(name, "$N")));
		const twin = fresh.some((f) => {
			const there = classBody(input.child, f).map((l) => l.replace(f, "$N"));
			return there.length > 0 && there.every((l) => body.has(l)) && there.length >= body.size * 0.8;
		});
		if (twin) out.push("Rename Class");
		else {
			const path = [...input.parent].find(([, t]) => classSpan(t, name) !== null)?.[0] ?? "";
			const outcome = classifyUnit({ path, owner: name }, input.parent, input.child, input.renames);
			const same =
				outcome === "removed" &&
				classInHome(input.parent, input.child, input.renames, path, name) === "inlined";
			if (outcome === "merged" || same) out.push("Inline Class");
		}
	}
	return out;
}

/** A class that kept its name but now lives in a different file than its renamed home. */
function moveClass(input: CommitInput): boolean {
	return [...input.parent].some(([path, text]) =>
		[...text.matchAll(/^class\s+(\w+)/gm)].some((m) => {
			const name = m[1] ?? "";
			const home = input.renames.get(path) ?? path;
			if (classSpan(input.child.get(home) ?? "", name) !== null) return false;
			const there = [...input.child].filter(([, t]) => classSpan(t, name) !== null);
			const body = new Set(normalise(classSpan(text, name) ?? []));
			return there.some(([, t]) => {
				const now = normalise(classSpan(t, name) ?? []);
				return now.filter((l) => body.has(l)).length / Math.max(body.size, 1) >= MERGE_SHARE;
			});
		}),
	);
}

/** Every file has the same text up to whitespace and trailing commas. */
export function reformatOnly(input: CommitInput): boolean {
	if (input.parent.size !== input.child.size || input.parent.size === 0) return false;
	return [...input.parent].every(([path, text]) => {
		const after = input.child.get(input.renames.get(path) ?? path);
		return (
			after !== undefined &&
			normalisedContent(text.split("\n")) === normalisedContent(after.split("\n"))
		);
	});
}

/** The WHAT labels of a commit, sorted; empty when no rule applies. */
export function whatLabels(input: CommitInput): string[] {
	const before = all(input.parent);
	const after = all(input.child);
	const found = new Set<string>(classLabels(input));
	const rules: Array<[string, boolean]> = [
		["Remove Parameter", removeParameter(input)],
		["Inline Method", inlineMethod(input, before, after)],
		["Rename Method", renameMethod(before, after)],
		["Extract Method", extractMethod(input, before, after)],
		["Move Class", moveClass(input)],
		["Move File", input.renames.size > 0],
		["Reformat", reformatOnly(input) && input.renames.size === 0],
	];
	for (const [label, applies] of rules) if (applies) found.add(label);
	return [...found].sort();
}
