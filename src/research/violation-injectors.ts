/**
 * Mechanical APOSD violation injectors (research only; nothing here feeds `trellis audit`
 * or scoring).
 *
 * Each injector takes Python source and returns the source with ONE known-positive unit
 * added, or null when the source has no suitable site. Edits are additive or rename-only so
 * the project's own tests keep passing. The point is to measure detector RECALL on known
 * positives and to catch regressions.
 *
 * Synthetic data must never be used for precision or for thresholds: the injected shapes are
 * the canonical textbook forms, far easier to detect than real violations, so a recall figure
 * measured here is an upper bound and says nothing about false positives.
 */
import { createHash } from "node:crypto";
import { type CallableFact, type ClassFact, pythonAposdFacts } from "../python/aposd-facts.ts";
import { pythonDocstrings } from "../python/docstrings.ts";
import { parsePython, pythonLineKinds } from "../python/parser.ts";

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
}

interface Parsed {
	lines: string[];
	callables: CallableFact[];
	classes: ClassFact[];
}

const MIN_METHOD_SLOC = 3;
const MIN_FACADE_METHODS = 3;
const MAX_FACADE_METHODS = 5;
const MAIN_GUARD = /^if\s+__name__\s*==\s*["']__main__["']\s*:/;
const DUNDER = /^__.*__$/;

/** Parse once; null when the file does not parse cleanly (no safe site can be located). */
function parse(source: string): Parsed | null {
	const parsed = parsePython("injected.py", source);
	if (parsed.diagnostics.length > 0) return null;
	const docstrings = pythonDocstrings(parsed.tree, source);
	const kinds = pythonLineKinds(parsed.tree, source, docstrings).kinds;
	const facts = pythonAposdFacts(parsed.tree, source, kinds);
	return { lines: source.split("\n"), callables: facts.callables, classes: facts.classes };
}

/** Items in seeded-hash order: stable per seed, independent of input order given the ids. */
function seededOrder<T>(
	items: readonly T[],
	seed: string,
	domain: string,
	id: (t: T) => string,
): T[] {
	const digest = (t: T) =>
		createHash("sha256")
			.update(`${seed}\0${domain}\0${id(t)}`)
			.digest("hex");
	return [...items].sort(
		(a, b) => digest(a).localeCompare(digest(b)) || id(a).localeCompare(id(b)),
	);
}

function indentOf(line: string): string {
	return /^[ \t]*/.exec(line)?.[0] ?? "";
}

/** A line with string literals and comments blanked, so bracket counting ignores their contents. */
function codeOnly(line: string): string {
	return line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/#.*$/, "");
}

/** Last line (0-based) of the def header starting at `startLine`, or null when the body shares it. */
function headerEnd(lines: readonly string[], startLine: number): number | null {
	let depth = 0;
	for (let i = startLine; i < lines.length; i++) {
		const code = codeOnly(lines[i] ?? "");
		depth += (code.match(/[([{]/g)?.length ?? 0) - (code.match(/[)\]}]/g)?.length ?? 0);
		if (depth === 0 && /\)\s*(->.*)?:\s*$/.test(code)) return i;
		if (depth < 0 || (depth === 0 && i > startLine + 50)) return null;
	}
	return null;
}

/** Names that make a plain instance method safe to rename or wrap. */
function isPlainMethod(fn: CallableFact, cls: ClassFact | undefined): boolean {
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

function callArguments(fn: CallableFact): string {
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
function plainParameters(fn: CallableFact): string {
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

/** Insert point for appended top-level code: before a trailing `if __name__ == "__main__"` block. */
function appendPoint(lines: readonly string[]): number {
	for (let i = lines.length - 1; i >= 0; i--) if (MAIN_GUARD.test(lines[i] ?? "")) return i;
	let end = lines.length;
	while (end > 0 && (lines[end - 1] ?? "").trim() === "") end--;
	return end;
}

function appendBlock(parsed: Parsed, kind: string, block: readonly string[]): Injection {
	const lines = [...parsed.lines];
	const at = appendPoint(lines);
	const tail = lines.slice(at);
	const head = lines.slice(0, at);
	const trailing = tail.length === 0 || tail.every((l) => l.trim() === "");
	const out = [...head, "", "", ...block, ...(trailing ? [""] : ["", "", ...tail])];
	return { source: out.join("\n"), kind, line: head.length + 3 };
}

/** Whether any of `names` already occurs in the source text. */
function mentionsAny(source: string, names: readonly string[]): boolean {
	return names.some((n) => source.includes(n));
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
		const start = fn.range.start.line - 1;
		const end = headerEnd(parsed.lines, start);
		const first = parsed.lines[start] ?? "";
		const rename = new RegExp(`^(\\s*def\\s+)${fn.name}\\b`);
		const body = parsed.lines[(end ?? start) + 1] ?? "";
		if (end === null || !rename.test(first) || body.trim() === "") continue;
		const indent = indentOf(first);
		const bodyIndent = indentOf(body);
		if (bodyIndent.length <= indent.length) continue;
		const header = parsed.lines.slice(start, end + 1);
		const forwarder = [
			...header,
			`${bodyIndent}return self._${fn.name}_impl(${callArguments(fn)})`,
			"",
		];
		const lines = [...parsed.lines];
		lines[start] = first.replace(rename, `$1_${fn.name}_impl`);
		lines.splice(start, 0, ...forwarder);
		return { source: lines.join("\n"), kind, line: start + 1 };
	}
	return null;
}

/** `aposd.pass-through-class`: append a facade that forwards most public methods of a class. */
export function injectPassThroughClass(source: string, seed: string): Injection | null {
	const parsed = parse(source);
	if (parsed === null) return null;
	const kind = "aposd.pass-through-class";
	const candidates = parsed.classes
		.filter((cls) => cls.parentCallable === null && !source.includes(`${cls.name}Facade`))
		.map((cls) => ({
			cls,
			methods: parsed.callables.filter(
				(fn) => fn.classIndex === cls.index && isPlainMethod(fn, cls) && !fn.stub,
			),
		}))
		.filter((c) => c.methods.length >= MIN_FACADE_METHODS);
	const pick = seededOrder(candidates, seed, kind, (c) => c.cls.ownerKey)[0];
	if (pick === undefined) return null;
	const methods = pick.methods.slice(0, MAX_FACADE_METHODS);
	const block = [
		`class ${pick.cls.name}Facade:`,
		"    def __init__(self, inner):",
		"        self._inner = inner",
		...methods.flatMap((fn) => [
			"",
			`    def ${fn.name}(${plainParameters(fn)}):`,
			`        return self._inner.${fn.name}(${callArguments(fn)})`,
		]),
	];
	return appendBlock(parsed, kind, block);
}

/** `aposd.pass-through-variable`: append a four-function chain that only passes `ctx` down. */
export function injectPassThroughVariable(source: string, _seed: string): Injection | null {
	const parsed = parse(source);
	const names = ["_inject_a", "_inject_b", "_inject_c", "_inject_d"];
	if (parsed === null || mentionsAny(source, names)) return null;
	const block = [
		"def _inject_a(x, ctx=None):",
		"    return _inject_b(x, ctx)",
		"",
		"",
		"def _inject_b(x, ctx=None):",
		"    return _inject_c(x, ctx)",
		"",
		"",
		"def _inject_c(x, ctx=None):",
		"    return (x, _inject_d(ctx))",
		"",
		"",
		"def _inject_d(ctx=None):",
		"    if ctx is None:",
		"        return 0",
		"    return ctx",
	];
	return appendBlock(parsed, "aposd.pass-through-variable", block);
}

const HANDLER_OPENERS = ["open(path)", 'open(path, "rb")', 'open(path, "r")'] as const;

/** `aposd.repeated-handler`: append three functions with the same `except OSError` body. */
export function injectRepeatedHandler(source: string, _seed: string): Injection | null {
	const parsed = parse(source);
	const names = ["_inject_read_a", "_inject_read_b", "_inject_read_c"];
	if (parsed === null || mentionsAny(source, names)) return null;
	const block = names.flatMap((name, i) => [
		...(i === 0 ? [] : ["", ""]),
		`def ${name}(path):`,
		"    try:",
		`        return ${HANDLER_OPENERS[i]}.read()`,
		"    except OSError as exc:",
		"        detail = str(exc)",
		"        return detail",
	]);
	return appendBlock(parsed, "aposd.repeated-handler", block);
}

export const INJECTORS: Record<InjectionKind, (source: string, seed: string) => Injection | null> =
	{
		"aposd.pass-through-method": injectPassThroughMethod,
		"aposd.pass-through-class": injectPassThroughClass,
		"aposd.pass-through-variable": injectPassThroughVariable,
		"aposd.repeated-handler": injectRepeatedHandler,
	};
