/**
 * The cheap WHAT label of a commit (research only): a handful of refactoring types read from the
 * parent and child text of the touched files, named as the ActRef taxonomy names them. This is not
 * a refactoring detector: each label is one narrow textual rule and a commit may carry none.
 */

import type { CommitInput } from "./commit-fix-types.ts";
import { normalisedContent } from "./design-fix.ts";
import { classifyUnit, classSpan, MERGE_SHARE, normalise, type Tree } from "./survival-text.ts";

interface Def {
	name: string;
	params: string[];
	body: string[];
}

const DEF = /^([ \t]*)(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(([^)]*)\)[^:\n]*:/gm;

const paramName = (raw: string): string =>
	raw.trim().replace(/^\*+/, "").split(/[:=]/)[0]?.trim() ?? "";

/** Every `def` of a module with its parameter names (self and cls excluded) and body lines. */
function defsOf(text: string): Def[] {
	const lines = text.split("\n");
	return [...text.matchAll(DEF)].map((m) => {
		const at = text.slice(0, m.index).split("\n").length - 1;
		const indent = (m[1] ?? "").length;
		let end = at + 1;
		while (end < lines.length) {
			const line = lines[end] ?? "";
			if (line.trim() !== "" && (line.match(/^\s*/)?.[0] ?? "").length <= indent) break;
			end++;
		}
		return {
			name: m[2] ?? "",
			params: (m[3] ?? "")
				.split(",")
				.map(paramName)
				.filter((p) => p !== "" && p !== "self" && p !== "cls"),
			body: normalise(lines.slice(at + 1, end)),
		};
	});
}

const all = (tree: Tree): Def[] => [...tree.values()].flatMap(defsOf);
const names = (defs: readonly Def[]): Set<string> => new Set(defs.map((d) => d.name));

const mask = (lines: readonly string[], name: string): string =>
	lines.map((line) => line.replace(new RegExp(`\\b${name}\\b`, "g"), "$N")).join("\n");

const calls = (tree: Tree, name: string): number =>
	[...tree.values()].reduce(
		(n, text) => n + (text.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0),
		0,
	);

function removeParameter(input: CommitInput): boolean {
	return [...input.parent].some(([path, text]) => {
		const after = defsOf(input.child.get(input.renames.get(path) ?? path) ?? "");
		return defsOf(text).some((d) =>
			after.some(
				(a) =>
					a.name === d.name &&
					a.params.length < d.params.length &&
					a.params.every((p) => d.params.includes(p)),
			),
		);
	});
}

/** Methods whose definition vanished while every call of them vanished with it. */
function inlineMethod(input: CommitInput, before: Def[], after: Def[]): boolean {
	const kept = names(after);
	return before.some(
		(d) =>
			!kept.has(d.name) &&
			calls(input.parent, d.name) > 1 &&
			calls(input.child, d.name) === 0 &&
			d.body.length > 0,
	);
}

function renameMethod(before: Def[], after: Def[]): boolean {
	const old = names(before);
	const fresh = after.filter((d) => !old.has(d.name) && d.body.length > 0);
	const kept = names(after);
	return before.some(
		(d) =>
			!kept.has(d.name) &&
			fresh.some((a) => mask(a.body, a.name) === mask(d.body, d.name) && a.name !== d.name),
	);
}

function extractMethod(input: CommitInput, before: Def[], after: Def[]): boolean {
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
			if (outcome === "merged") out.push("Inline Class");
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
