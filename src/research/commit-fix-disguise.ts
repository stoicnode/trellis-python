/**
 * Finding-level disguises of the commit categoriser (research only): a pass-through finding that
 * vanishes from the analyzer's report without the design having changed. A callee that was merely
 * renamed, a forwarder that gained an argument, and a threaded parameter whose last reader moved
 * out of the file all make the finding disappear while the forwarding stays. Text rules, as
 * exact as `commit-fix-defs.ts`.
 */

import { type DefSpan, scanText } from "./commit-fix-defs.ts";
import type { KindFinding } from "./commit-fix-facts.ts";
import { nameOf } from "./commit-fix-pair.ts";
import type { CommitInput } from "./commit-fix-types.ts";
import { MERGE_SHARE } from "./survival-text.ts";

/** The code of a def's body: header, docstrings and comments out, whitespace squeezed. */
const codeOf = (d: DefSpan): string[] =>
	d.body
		.join("\n")
		.replace(/[rRbBuU]?("""|''')[\s\S]*?\1/g, "")
		.split("\n")
		.filter((l) => l !== "");

const defOf = (text: string | undefined, name: string, cls: string | null) =>
	scanText(text ?? "").defs.find((d) => d.name === name && d.cls === cls);

/** Whether every use of `name` in the code is a bare call argument (`f(name)`, `f(k=name)`). */
function onlyForwarded(code: string, name: string): boolean {
	const uses = [...code.matchAll(new RegExp(`(?<![\\w.])${name}(?!\\w)`, "g"))];
	let value = 0;
	for (const m of uses) {
		const [before, after] = [code.slice(0, m.index), code.slice(m.index + name.length)];
		if (/^\s*=(?!=)/.test(after)) continue;
		const open = (before.match(/\(/g)?.length ?? 0) - (before.match(/\)/g)?.length ?? 0);
		if (open <= 0 || !/[(,]\s*(?:\w+\s*=\s*)?$/.test(before) || !/^\s*[,)]/.test(after))
			return false;
		value++;
	}
	return value > 0;
}

/** Defs of `text`, among `names` when given, that take `variable` and only pass it on. */
function forwarders(text: string, variable: string, names: ReadonlySet<string> | null): number {
	return scanText(text).defs.filter(
		(d) =>
			d.params.includes(variable) &&
			(names === null || names.has(d.name)) &&
			onlyForwarded(codeOf(d).join("\n"), variable),
	).length;
}

/**
 * Whether the variable of a vanished pass-through-variable finding is still threaded: as many
 * defs of the file as before (the chain's own, or new ones, so a renamed callee counts) still take
 * it and do nothing but pass it on. The analyzer stops reporting a chain when its last reader
 * moves out of reach (a call on an object), but the parameter is still passed through.
 */
export function stillThreaded(p: KindFinding, input: CommitInput): boolean {
	const variable = p.owner.split("#")[1];
	if (p.kind !== "pass-through-variable" || variable === undefined) return false;
	const [before, after] = [
		input.parent.get(p.path) ?? "",
		input.child.get(input.renames.get(p.path) ?? p.path) ?? "",
	];
	const had = new Set(scanText(before).defs.map((d) => d.name));
	const chain = new Set(p.defs);
	const now = new Set(scanText(after).defs.flatMap((d) => (!had.has(d.name) ? [d.name] : [])));
	const was = forwarders(before, variable, chain);
	return was > 0 && forwarders(after, variable, new Set([...chain, ...now])) >= was;
}

/** The callee of the `return callee(...)` statement of a body, or null. */
const calleeOf = (code: readonly string[]): string | null =>
	[...code]
		.reverse()
		.flatMap((l) => l.match(/^return (?:await )?([\w.]+(?:\(\)[\w.]*)?)\(/)?.[1] ?? [])[0] ?? null;

/**
 * Whether a vanished forwarder was renamed: a def new in the child has at least half of its
 * parameter names and calls the same callee, so the forwarding stayed under another name (its
 * callers were rewired to it, which the absorption rule alone would read as a removal's tail).
 */
export function renamedForwarder(p: KindFinding, input: CommitInput): string | null {
	const old = defOf(input.parent.get(p.path), nameOf(p.owner), p.className);
	const callee = old === undefined ? null : calleeOf(codeOf(old));
	if (old === undefined || callee === null || old.params.length === 0) return null;
	const known = new Set([...input.parent.values()].flatMap((t) => scanText(t).defs.map(keyOf)));
	for (const text of input.child.values()) {
		for (const d of scanText(text).defs) {
			const shared = d.params.filter((x) => old.params.includes(x)).length;
			if (known.has(keyOf(d)) || shared / old.params.length < MERGE_SHARE - 0.1) continue;
			if (codeOf(d).some((l) => l.includes(`${callee}(`))) return d.name;
		}
	}
	return null;
}

const keyOf = (d: DefSpan): string => `${d.cls ?? ""}.${d.name}`;

const ARGUMENT = /^\*{0,2}\w+(?:\s*=\s*[\w.]+)?,?$/;

/**
 * Whether a forwarder that still exists still forwards: every code line it had is still there, and
 * the lines it gained are arguments of the forwarded call plus at most one other statement. A
 * forwarder that gains an argument or sets a keyword is changed, not given a purpose.
 */
export function stillForwards(p: KindFinding, input: CommitInput): boolean {
	const [name, home] = [nameOf(p.owner), input.renames.get(p.path) ?? p.path];
	const [was, now] = [
		defOf(input.parent.get(p.path), name, p.className),
		defOf(input.child.get(home), name, p.className),
	];
	if (was === undefined || now === undefined) return false;
	const before = new Set(codeOf(was));
	const after = codeOf(now);
	const kept = new Set(after);
	if (![...before].every((l) => kept.has(l))) return false;
	return after.filter((l) => !before.has(l) && !ARGUMENT.test(l)).length <= 1;
}
