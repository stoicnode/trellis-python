/**
 * Mechanical APOSD violation injectors (research only; nothing here feeds `trellis audit`
 * or scoring).
 *
 * Each injector takes Python source and returns the source with ONE known-positive unit
 * added, or null when the source has no suitable site. Edits are additive or rename-only and
 * guarded by skip rules, which makes behaviour preservation likely but NOT proven: the
 * project's own tests only confirm what they cover and import. The shapes sit at the detector
 * thresholds by construction, so the pass rate measured here is a self-check (a regression
 * guard), not recall, and says nothing about false positives or thresholds.
 */
import { createHash } from "node:crypto";
import type { Tree } from "@lezer/common";
import { type CallableFact, type ClassFact, pythonAposdFacts } from "../python/aposd-facts.ts";
import { pythonDocstrings } from "../python/docstrings.ts";
import { parsePython, pythonLineKinds } from "../python/parser.ts";
import { lineOf, lineStarts, nodeFromCursor } from "../python/tree.ts";
import { headerEnd, renameHazard } from "./injection-eligibility.ts";

export const INJECTION_KINDS = [
	"aposd.pass-through-method",
	"aposd.pass-through-class",
	"aposd.pass-through-variable",
	"aposd.repeated-handler",
] as const;
export type InjectionKind = (typeof INJECTION_KINDS)[number];

export interface Injection {
	source: string;
	kind: string;
	/** 1-based line of the first line of the injected unit in the returned source. */
	line: number;
	/** 1-based last line of the injected unit in the returned source (inclusive). */
	endLine: number;
}

export interface Parsed {
	lines: string[];
	tree: Tree;
	callables: CallableFact[];
	classes: ClassFact[];
	/** `ownerKey`s of callables that start with a docstring. */
	documented: Set<string>;
}

/** Plain code-unit comparison: locale-independent, so orders are stable across machines. */
export function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

const MIN_METHOD_SLOC = 3;
const MAX_FACADE_METHODS = 5;
const MAIN_GUARD = /^if\s+__name__\s*==\s*["']__main__["']\s*:/;
const DUNDER = /^__.*__$/;

/** Parse once; null when the file does not parse cleanly (no safe site can be located). */
export function parse(source: string): Parsed | null {
	const parsed = parsePython("injected.py", source);
	if (parsed.diagnostics.length > 0) return null;
	const docstrings = pythonDocstrings(parsed.tree, source);
	const kinds = pythonLineKinds(parsed.tree, source, docstrings).kinds;
	const facts = pythonAposdFacts(parsed.tree, source, kinds);
	return {
		lines: source.split("\n"),
		tree: parsed.tree,
		callables: facts.callables,
		classes: facts.classes,
		documented: new Set(
			docstrings.flatMap((d) =>
				d.owner === "function" && d.ownerKey !== null ? [d.ownerKey] : [],
			),
		),
	};
}

/** Seeded integer in [min, max], stable per (seed, domain). */
export function seededInt(seed: string, domain: string, min: number, max: number): number {
	const hex = createHash("sha256").update(`${seed}\0${domain}`).digest("hex").slice(0, 8);
	return min + (Number.parseInt(hex, 16) % (max - min + 1));
}

/** The injection when re-parsing it shows the expected unit at `line`, else null. */
function confirmed(
	out: Injection,
	expect: { type: "callable" | "class"; name: string },
): Injection | null {
	const again = parse(out.source);
	if (again === null) return null;
	const present =
		expect.type === "class"
			? again.classes.some((c) => c.name === expect.name && c.range.start.line === out.line)
			: again.callables.some((f) => f.name === expect.name && f.range.start.line === out.line);
	return present ? out : null;
}

/** Items in seeded-hash order: stable per seed, independent of input order given the ids. */
export function seededOrder<T>(
	items: readonly T[],
	seed: string,
	domain: string,
	id: (t: T) => string,
): T[] {
	const digest = (t: T) =>
		createHash("sha256")
			.update(`${seed}\0${domain}\0${id(t)}`)
			.digest("hex");
	return [...items].sort((a, b) => compareText(digest(a), digest(b)) || compareText(id(a), id(b)));
}

export function indentOf(line: string): string {
	return /^[ \t]*/.exec(line)?.[0] ?? "";
}

/** Names that make a plain instance method safe to rename or wrap. */
export function isPlainMethod(fn: CallableFact, cls: ClassFact | undefined): boolean {
	return (
		cls !== undefined &&
		cls.parentCallable === null &&
		fn.parentCallable === null &&
		fn.isPublic &&
		!DUNDER.test(fn.name) &&
		fn.decorators.length === 0 &&
		!fn.isAsync &&
		fn.params[0]?.name === "self" &&
		fn.params[0].kind === "positional"
	);
}

export function callArguments(fn: CallableFact): string {
	return fn.params
		.slice(1)
		.map((p) => {
			if (p.kind === "var-positional") return `*${p.name}`;
			if (p.kind === "var-keyword") return `**${p.name}`;
			return p.kind === "keyword-only" ? `${p.name}=${p.name}` : p.name;
		})
		.join(", ");
}

/** A plain signature (no annotations; defaults become None) so appended code cannot fail at import. */
export function plainParameters(fn: CallableFact): string {
	const out: string[] = ["self"];
	let barred = fn.params.some((p) => p.kind === "var-positional");
	for (const p of fn.params.slice(1)) {
		if (p.kind === "var-positional") out.push(`*${p.name}`);
		else if (p.kind === "var-keyword") out.push(`**${p.name}`);
		else {
			if (p.kind === "keyword-only" && !barred) {
				out.push("*");
				barred = true;
			}
			out.push(p.hasDefault ? `${p.name}=None` : p.name);
		}
	}
	return out.join(", ");
}

/**
 * Insert point (0-based line) for appended top-level code: before the last top-level
 * `if __name__ == "__main__":` statement of the parse tree (text that merely looks like the
 * guard inside a docstring or string does not count), else after the last non-blank line.
 */
function appendPoint(parsed: Parsed, source: string): number {
	const starts = lineStarts(source);
	const guards = nodeFromCursor(parsed.tree.cursor()).children.filter(
		(n) => n.name === "IfStatement" && MAIN_GUARD.test(source.slice(n.from, n.to)),
	);
	const last = guards.at(-1);
	if (last !== undefined) return lineOf(starts, last.from) - 1;
	let end = parsed.lines.length;
	while (end > 0 && (parsed.lines[end - 1] ?? "").trim() === "") end--;
	return end;
}

export function appendBlock(
	parsed: Parsed,
	kind: string,
	block: readonly string[],
	expect: { type: "callable" | "class"; name: string },
): Injection | null {
	const lines = [...parsed.lines];
	const at = appendPoint(parsed, lines.join("\n"));
	const tail = lines.slice(at);
	const head = lines.slice(0, at);
	const trailing = tail.length === 0 || tail.every((l) => l.trim() === "");
	const out = [...head, "", "", ...block, ...(trailing ? [""] : ["", "", ...tail])];
	const line = head.length + 3;
	return confirmed(
		{ source: out.join("\n"), kind, line, endLine: line + block.length - 1 },
		expect,
	);
}

/** Whether any of `names` already occurs in the source text. */
function mentionsAny(source: string, names: readonly string[]): boolean {
	return names.some((n) => source.includes(n));
}

/** The renamed-plus-forwarder injection for `fn`, or null when this method is not a safe site. */
function forwardMethod(parsed: Parsed, source: string, fn: CallableFact): Injection | null {
	const cls = fn.classIndex === null ? undefined : parsed.classes[fn.classIndex];
	const start = fn.range.start.line - 1;
	const end = headerEnd(parsed.lines, start);
	const first = parsed.lines[start] ?? "";
	const rename = new RegExp(`^(\\s*def\\s+)${fn.name}\\b`);
	const body = parsed.lines[(end ?? start) + 1] ?? "";
	if (cls === undefined || end === null || !rename.test(first) || body.trim() === "") return null;
	const bodyIndent = indentOf(body);
	if (bodyIndent.length <= indentOf(first).length) return null;
	const header = parsed.lines.slice(start, end + 1);
	if (renameHazard(parsed, source, fn, cls, header.join("\n")) !== null) return null;
	const lines = [...parsed.lines];
	lines[start] = first.replace(rename, `$1_${fn.name}_impl`);
	lines.splice(
		start,
		0,
		...header,
		`${bodyIndent}return self._${fn.name}_impl(${callArguments(fn)})`,
		"",
	);
	return confirmed(
		{
			source: lines.join("\n"),
			kind: "aposd.pass-through-method",
			line: start + 1,
			endLine: start + header.length + 1,
		},
		{ type: "callable", name: fn.name },
	);
}

/** `aposd.pass-through-method`: rename a public method and put a forwarding twin in its place. */
export function injectPassThroughMethod(source: string, seed: string): Injection | null {
	const parsed = parse(source);
	if (parsed === null) return null;
	const kind = "aposd.pass-through-method";
	const eligible = parsed.callables.filter((fn) => {
		const cls = fn.classIndex === null ? undefined : parsed.classes[fn.classIndex];
		const same = parsed.callables.filter((o) => o.ownerKey === fn.ownerKey).length;
		return (
			isPlainMethod(fn, cls) &&
			fn.params.length >= 2 &&
			!fn.stub &&
			fn.forward === null &&
			fn.sloc >= MIN_METHOD_SLOC &&
			same === 1 &&
			!source.includes(`_${fn.name}_impl`)
		);
	});
	for (const fn of seededOrder(eligible, seed, kind, (f) => f.ownerKey)) {
		const out = forwardMethod(parsed, source, fn);
		if (out !== null) return out;
	}
	return null;
}

/**
 * `aposd.pass-through-class`: append a facade that forwards 3 to 5 (seeded) public methods of a
 * class. Seeded variant: the wrapped object is stored as `self._inner` or as public `self.inner`.
 */
export function injectPassThroughClass(source: string, seed: string): Injection | null {
	return injectFacade(source, seed, 3, MAX_FACADE_METHODS, "aposd.pass-through-class");
}

/** The facade injection with `min` to `max` forwarded methods (research harness: 2 is mid-band). */
export function injectFacade(
	source: string,
	seed: string,
	min: number,
	max: number,
	kind: string,
): Injection | null {
	const parsed = parse(source);
	if (parsed === null) return null;
	const candidates = parsed.classes
		.filter((cls) => cls.parentCallable === null && !source.includes(`${cls.name}Facade`))
		.map((cls) => ({
			cls,
			methods: parsed.callables.filter(
				(fn) => fn.classIndex === cls.index && isPlainMethod(fn, cls) && !fn.stub,
			),
		}))
		.filter((c) => c.methods.length >= min);
	const pick = seededOrder(candidates, seed, kind, (c) => c.cls.ownerKey)[0];
	if (pick === undefined) return null;
	const size = seededInt(seed, `${kind}:size`, min, Math.min(max, pick.methods.length));
	const chosen = seededOrder(pick.methods, seed, `${kind}:methods`, (f) => f.ownerKey)
		.slice(0, size)
		.sort((a, b) => a.index - b.index);
	const store = seededInt(seed, `${kind}:store`, 0, 1) === 0 ? "_inner" : "inner";
	const block = [
		`class ${pick.cls.name}Facade:`,
		"    def __init__(self, inner):",
		`        self.${store} = inner`,
		...chosen.flatMap((fn) => [
			"",
			`    def ${fn.name}(${plainParameters(fn)}):`,
			`        return self.${store}.${fn.name}(${callArguments(fn)})`,
		]),
	];
	return appendBlock(parsed, kind, block, { type: "class", name: `${pick.cls.name}Facade` });
}

/**
 * `aposd.pass-through-variable`: append a chain of 2, 3 or 4 (seeded) intermediates that only
 * pass `ctx` down to a final function that reads it.
 */
export function injectPassThroughVariable(source: string, seed: string): Injection | null {
	const parsed = parse(source);
	const kind = "aposd.pass-through-variable";
	if (parsed === null || mentionsAny(source, ["_inject_p", "_inject_use"])) return null;
	const links = seededInt(seed, `${kind}:links`, 2, 4);
	const block = [
		...Array.from({ length: links }, (_, i) => [
			`def _inject_p${i}(x, ctx=None):`,
			i === links - 1 ? "    return (x, _inject_use(ctx))" : `    return _inject_p${i + 1}(x, ctx)`,
			"",
			"",
		]).flat(),
		"def _inject_use(ctx=None):",
		"    if ctx is None:",
		"        return 0",
		"    return ctx",
	];
	return appendBlock(parsed, kind, block, { type: "callable", name: "_inject_p0" });
}

const HANDLER_OPENERS = ["open(path)", 'open(path, "rb")', 'open(path, "r")'] as const;
const HANDLER_BODIES: readonly (readonly string[])[] = [
	["detail = str(exc)", "return detail"],
	["detail = str(exc)", "text = detail.strip()", "return text"],
	["log(exc)", "detail = str(exc)", "return detail"],
];

/**
 * `aposd.repeated-handler`: append 3 to 5 (seeded) functions with the same `except OSError`
 * body of 2 or 3 statements, one variant of which calls `log()` (a small helper is appended).
 */
export function injectRepeatedHandler(source: string, seed: string): Injection | null {
	const parsed = parse(source);
	const kind = "aposd.repeated-handler";
	if (parsed === null || mentionsAny(source, ["_inject_read_"])) return null;
	const count = seededInt(seed, `${kind}:count`, 3, 5);
	const variant = seededInt(seed, `${kind}:body`, 0, HANDLER_BODIES.length - 1);
	const body = HANDLER_BODIES[variant] ?? [];
	const names = Array.from({ length: count }, (_, i) => `_inject_read_${"abcde"[i]}`);
	const handlers = names.flatMap((name, i) => [
		...(i === 0 ? [] : ["", ""]),
		`def ${name}(path):`,
		"    try:",
		`        return ${HANDLER_OPENERS[i % HANDLER_OPENERS.length]}.read()`,
		"    except OSError as exc:",
		...body.map((line) => `        ${line}`),
	]);
	const helper = variant === 2 ? ["", "", "def log(message):", "    return message"] : [];
	if (helper.length > 0 && /\blog\b/.test(source)) return null;
	return appendBlock(parsed, kind, [...handlers, ...helper], {
		type: "callable",
		name: "_inject_read_a",
	});
}

export const INJECTORS: Record<InjectionKind, (source: string, seed: string) => Injection | null> =
	{
		"aposd.pass-through-method": injectPassThroughMethod,
		"aposd.pass-through-class": injectPassThroughClass,
		"aposd.pass-through-variable": injectPassThroughVariable,
		"aposd.repeated-handler": injectRepeatedHandler,
	};
