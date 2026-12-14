/**
 * Workspace-package manifest machinery for import resolution (SPEC §5.4,
 * trellis-d214) — the **pure** half: no filesystem, no resolver state.
 *
 * A bare specifier naming a workspace package resolves through that package's
 * own manifest (documented supported subset):
 *
 * - `exports` — a string (root entry only), or a recursively nested map of
 *   conditions (including a root conditional object without a `"."` key).
 *   The importing file's governing tsconfig `customConditions` take
 *   precedence, followed by `import` → `require` → `default` → `types`.
 *   Keys and targets support a single `*` wildcard (longest literal prefix
 *   wins). Arrays and non-string scalar targets are `unsupported-exports`.
 *   A package **with** an `exports` map
 *   encapsulates: a subpath with no matching entry fails
 *   `exports-encapsulation` — there is no fallback file probe.
 * - Without `exports`: the root resolves via `main`, then `types`, then
 *   `index`; a subpath resolves as a plain file path inside the package.
 *
 * Each candidate string is then resolved like a relative specifier from the
 * package root (see `graph-resolve.ts`), so entry points pointing at absent
 * build outputs surface as documented `unresolved` (`no-target`) edges.
 */

import { relative } from "node:path";
import type ts from "typescript";
import type { EdgeResolution, UnresolvedReason } from "./graph-types.ts";

/** Built-in conditions tried after a governing tsconfig's custom conditions. */
const EXPORTS_CONDITIONS = ["import", "require", "default", "types"] as const;

/** Match `value` against a pattern with at most one `*`; returns the matched middle or null. */
export function wildcardMatch(pattern: string, value: string): string | null {
	const star = pattern.indexOf("*");
	if (star === -1 || pattern.indexOf("*", star + 1) !== -1) return null;
	const [prefix, suffix] = [pattern.slice(0, star), pattern.slice(star + 1)];
	if (!value.startsWith(prefix) || !value.endsWith(suffix)) return null;
	return value.slice(prefix.length, value.length - suffix.length);
}

/** The ordered conditions active for one resolution, with duplicate custom conditions removed. */
function activeConditions(customConditions: readonly string[]): string[] {
	return [...new Set([...customConditions, ...EXPORTS_CONDITIONS])];
}

/** Extract one selected target from recursively nested conditional exports. */
function exportsTarget(
	value: unknown,
	conditions: readonly string[],
): { target: string } | { unsupported: true } {
	if (typeof value === "string") return { target: value };
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { unsupported: true };
	}
	const conditional = value as Record<string, unknown>;
	for (const condition of conditions) {
		const selected = conditional[condition];
		if (selected === undefined) continue;
		const target = exportsTarget(selected, conditions);
		return target;
	}
	return { unsupported: true };
}

/** One exact `exports` entry lookup; unsupported shapes fail explicitly. */
function exactCandidate(
	value: unknown,
	conditions: readonly string[],
): { candidates: string[] } | { failure: UnresolvedReason } {
	const target = exportsTarget(value, conditions);
	return "unsupported" in target
		? { failure: "unsupported-exports" }
		: { candidates: [target.target] };
}

/** Single-`*` wildcard `exports` keys, longest literal prefix wins (documented subset). */
function wildcardCandidate(
	map: Record<string, unknown>,
	key: string,
	conditions: readonly string[],
): { candidates: string[] } | { failure: UnresolvedReason } {
	let best: { prefix: number; middle: string; target: ReturnType<typeof exportsTarget> } | null =
		null;
	for (const [pattern, value] of Object.entries(map)) {
		const middle = wildcardMatch(pattern, key);
		if (middle === null) continue;
		if (best === null || pattern.indexOf("*") > best.prefix) {
			best = { prefix: pattern.indexOf("*"), middle, target: exportsTarget(value, conditions) };
		}
	}
	if (best === null) return { failure: "exports-encapsulation" };
	return "unsupported" in best.target
		? { failure: "unsupported-exports" }
		: { candidates: [best.target.target.replace("*", best.middle)] };
}

/**
 * Manifest `exports` lookup for `subpath` (`""` = the package root); returns
 * candidate target paths or a failure reason (see the module docblock).
 */
export function exportsCandidates(
	exports: unknown,
	subpath: string,
	customConditions: readonly string[] = [],
): { candidates: string[] } | { failure: UnresolvedReason } {
	const key = subpath === "" ? "." : `./${subpath}`;
	if (typeof exports === "string") {
		return key === "." ? { candidates: [exports] } : { failure: "exports-encapsulation" };
	}
	if (typeof exports !== "object" || exports === null || Array.isArray(exports)) {
		return { failure: "unsupported-exports" };
	}
	const map = exports as Record<string, unknown>;
	const conditions = activeConditions(customConditions);
	const hasSubpathKeys = Object.keys(map).some((entry) => entry.startsWith("."));
	if (!hasSubpathKeys) {
		return key === "." ? exactCandidate(map, conditions) : { failure: "exports-encapsulation" };
	}
	const exact = map[key];
	return exact !== undefined
		? exactCandidate(exact, conditions)
		: wildcardCandidate(map, key, conditions);
}

/** Manifest fallback candidates when no `exports` map governs (`main`, then `types`, then `index`). */
export function manifestCandidates(manifest: Record<string, unknown>, subpath: string): string[] {
	if (subpath !== "") return [subpath];
	const candidates = [manifest.main, manifest.types].filter(
		(field): field is string => typeof field === "string",
	);
	return candidates.length > 0 ? candidates : ["index"];
}

/** Conditions that conventionally point at source, tried first among the fallback leaves. */
const SOURCE_CONDITIONS = ["source", "development", "types"] as const;

/** Every string leaf of an `exports` entry, source-ish conditions first (deterministic order). */
function leafTargets(value: unknown, conditions: readonly string[]): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap((item) => leafTargets(item, conditions));
	if (typeof value !== "object" || value === null) return [];
	const map = value as Record<string, unknown>;
	const priority = [...conditions, ...SOURCE_CONDITIONS].filter((key) => key in map);
	const keys = [...new Set([...priority, ...Object.keys(map)])];
	return keys.flatMap((key) => leafTargets(map[key], conditions));
}

/** The raw `exports` entry value for `subpath` (wildcards substituted), or undefined. */
function exportsEntry(exports: unknown, key: string): { value: unknown; middle?: string } | null {
	if (typeof exports === "string") return key === "." ? { value: exports } : null;
	if (typeof exports !== "object" || exports === null) return null;
	const map = exports as Record<string, unknown>;
	if (Array.isArray(exports) || !Object.keys(map).some((entry) => entry.startsWith("."))) {
		return key === "." ? { value: exports } : null;
	}
	if (map[key] !== undefined) return { value: map[key] };
	for (const [pattern, value] of Object.entries(map)) {
		const middle = wildcardMatch(pattern, key);
		if (middle !== null) return { value, middle };
	}
	return null;
}

/**
 * Every declared target of the `exports` entry for `subpath`, regardless of
 * condition or shape (used only after the primary candidates resolved to no file).
 */
export function exportsLeafCandidates(
	exports: unknown,
	subpath: string,
	customConditions: readonly string[] = [],
): string[] {
	const entry = exportsEntry(exports, subpath === "" ? "." : `./${subpath}`);
	if (entry === null) return [];
	const leaves = leafTargets(entry.value, activeConditions(customConditions));
	const middle = entry.middle;
	return middle === undefined ? leaves : leaves.map((leaf) => leaf.replace("*", middle));
}

/** Output directory names that conventionally hold build output. */
const OUTPUT_DIRS = new Set([
	"dist",
	"build",
	"lib",
	"out",
	"esm",
	"cjs",
	"es",
	"types",
	"typings",
]);

/** Emitted extensions mapping back to a source module (`.d.ts` before `.ts`). */
const EMITTED_EXTENSION = /\.(?:d\.)?(?:[mc]?js|[mc]?ts|jsx|tsx)$/;

/** Where a package's tsconfig maps source to output, relative to the package root. */
export interface OutputMapping {
	outDir?: string;
	rootDir?: string;
}

/** Strip a leading `./` and trailing slashes from a tsconfig directory. */
function normalizeDir(dir: string | undefined): string | undefined {
	return dir === undefined ? undefined : dir.replace(/^\.\/?/, "").replace(/\/+$/, "");
}

/** Join directory parts, treating an undefined or empty directory as the package root. */
function joinDir(dir: string | undefined, rest: string): string {
	return dir === undefined || dir === "" ? rest : `${dir}/${rest}`;
}

/**
 * Deterministic source candidates (extensionless, package-root-relative) for a
 * declared entry that names absent build output: the tsconfig `outDir` →
 * `rootDir` mapping first, then conventional output directories (`dist/`, `lib/`, …)
 * mapped to `src/` or the package root.
 */
export function sourceFallbackCandidates(declared: string, mapping: OutputMapping): string[] {
	const base = declared.replace(/^\.\//, "").replace(EMITTED_EXTENSION, "");
	if (base === "" || base.startsWith("../")) return [];
	const out: string[] = [];
	const add = (path: string): void => {
		const cleaned = path.replace(/^\/+|\/+$/g, "");
		const value = cleaned === "" ? "index" : cleaned;
		if (!out.includes(value)) out.push(value);
	};
	const outDir = normalizeDir(mapping.outDir);
	const rootDir = normalizeDir(mapping.rootDir);
	if (outDir !== undefined && outDir !== "" && (base === outDir || base.startsWith(`${outDir}/`))) {
		const rest = base.slice(outDir.length);
		add(joinDir(rootDir, rest));
		add(`src/${rest}`);
		add(rest);
	}
	const segments = base.split("/");
	let start = 0;
	while (start < segments.length && OUTPUT_DIRS.has(segments[start] ?? "")) start++;
	const rest = segments.slice(start).join("/");
	if (start > 0) {
		if (rootDir !== undefined && rootDir !== "") add(`${rootDir}/${rest}`);
		add(`src/${rest}`);
		add(rest);
	} else {
		add(`src/${rest}`);
	}
	return out;
}

/** The package's own `outDir`/`rootDir` mapping, relative to the package root (SPEC §5.4). */
export function packageOutputMapping(pkgAbs: string, options: ts.CompilerOptions): OutputMapping {
	const rel = (dir: string | undefined): string | undefined =>
		dir === undefined ? undefined : relative(pkgAbs, dir).replace(/\\/g, "/");
	return {
		...(options.outDir === undefined ? {} : { outDir: rel(options.outDir) }),
		...(options.rootDir === undefined ? {} : { rootDir: rel(options.rootDir) }),
	};
}

/** First declared entry whose source-mapped candidates resolve; records the declared entry. */
export function findSourceFallback(
	declared: readonly string[],
	mapping: OutputMapping,
	pkgPath: string,
	attempt: (candidate: string) => EdgeResolution | null,
): EdgeResolution | null {
	for (const entry of declared) {
		for (const candidate of sourceFallbackCandidates(entry, mapping)) {
			const classified = attempt(candidate);
			if (classified?.status === "local" || classified?.status === "out-of-scope") {
				return { ...classified, sourceFallback: { declared: entry, packagePath: pkgPath } };
			}
		}
	}
	return null;
}
