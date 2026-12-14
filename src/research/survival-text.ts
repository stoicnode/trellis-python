/**
 * Pure text helpers for the survival test: class spans, normalised bodies and the outcome of one
 * unit between a pin tree and a latest tree (research only; no scoring input).
 */

export type Tree = ReadonlyMap<string, string>;

export const OUTCOMES = ["removed", "renamed", "merged", "changed", "unchanged"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const MERGE_SHARE = 0.6;
const JACCARD_FLOOR = 0.5;
const MIN_BODY_LINES = 3;

/** The source lines of `class name` (header to the line before the next dedent), or null. */
export function classSpan(text: string, name: string): string[] | null {
	const lines = text.split("\n");
	const header = new RegExp(`^(\\s*)class\\s+${name}\\b`);
	const start = lines.findIndex((line) => header.test(line));
	if (start < 0) return null;
	const indent = (lines[start]?.match(/^\s*/)?.[0] ?? "").length;
	let end = start + 1;
	while (end < lines.length) {
		const line = lines[end] ?? "";
		if (line.trim() !== "" && (line.match(/^\s*/)?.[0] ?? "").length <= indent) break;
		end++;
	}
	return lines.slice(start, end);
}

export function normalise(lines: readonly string[]): string[] {
	return lines
		.map((line) => line.trim().replace(/\s+/g, " "))
		.filter((line) => line !== "" && !line.startsWith("#"));
}

/** Non-blank, non-comment lines of the class (the unit's size for matching). */
export function classSloc(text: string, name: string): number {
	return normalise(classSpan(text, name) ?? []).length;
}

export function moduleSloc(text: string): number {
	return normalise(text.split("\n")).length;
}

function publicDefs(lines: readonly string[], toplevelOnly: boolean): string[] {
	const found = lines.flatMap((line) => {
		const m = line.match(/^(\s*)(?:async\s+)?(?:def|class)\s+([A-Za-z]\w*)/);
		return m ? [{ indent: (m[1] ?? "").length, name: m[2] ?? "" }] : [];
	});
	const body = toplevelOnly ? found : found.slice(1);
	const floor = Math.min(...body.map((d) => d.indent));
	return body
		.filter((d) => d.indent === floor && !d.name.startsWith("_"))
		.map((d) => d.name)
		.sort();
}

export function jaccard(a: readonly string[], b: readonly string[]): number {
	const left = new Set(a);
	const right = new Set(b);
	if (left.size === 0 && right.size === 0) return 1;
	let shared = 0;
	for (const line of left) if (right.has(line)) shared++;
	return shared / (left.size + right.size - shared);
}

/** Two bodies differ enough to count as substantially changed (or their public set changed). */
function changed(before: string[], after: string[], publicBefore: string[], publicAfter: string[]) {
	return (
		jaccard(normalise(before), normalise(after)) < JACCARD_FLOOR ||
		publicBefore.join("\0") !== publicAfter.join("\0")
	);
}

/** Whether `text` holds at least `MERGE_SHARE` of the body's normalised lines. */
function holdsBody(body: ReadonlySet<string>, text: string): boolean {
	const there = new Set(normalise(text.split("\n")));
	let hit = 0;
	for (const line of body) if (there.has(line)) hit++;
	return hit / body.size >= MERGE_SHARE;
}

/** The one other file in `latest` that holds at least 60% of the body's normalised lines, or null. */
export function absorbingFile(lines: readonly string[], latest: Tree, skip: string): string | null {
	const body = new Set(normalise(lines));
	if (body.size < MIN_BODY_LINES) return null;
	for (const [path, text] of latest) if (path !== skip && holdsBody(body, text)) return path;
	return null;
}

/**
 * Whether the home file itself, which no longer defines the class, holds the body: the same-file
 * Inline Class that {@link absorbingFile} cannot see because it skips the home file. The text is
 * the child's, so it is already the home file minus the class's own span.
 */
export function absorbedInHome(lines: readonly string[], homeText: string): boolean {
	const body = new Set(normalise(lines));
	return body.size >= MIN_BODY_LINES && holdsBody(body, homeText);
}

const absorbedElsewhere = (lines: readonly string[], latest: Tree, skip: string): boolean =>
	absorbingFile(lines, latest, skip) !== null;

export interface UnitRef {
	path: string;
	/** Class name, or "module" for a module unit. */
	owner: string;
}

function classOutcome(
	unit: UnitRef,
	pin: Tree,
	latest: Tree,
	renames: ReadonlyMap<string, string>,
) {
	const before = classSpan(pin.get(unit.path) ?? "", unit.owner) ?? [];
	const home = renames.get(unit.path) ?? unit.path;
	const here = classSpan(latest.get(home) ?? "", unit.owner);
	if (here !== null) {
		const moved = home !== unit.path;
		if (changed(before, here, publicDefs(before, false), publicDefs(here, false))) return "changed";
		return moved ? "renamed" : "unchanged";
	}
	const elsewhere = [...latest].filter(([, text]) => classSpan(text, unit.owner) !== null);
	if (elsewhere.length === 1) return "renamed";
	if (absorbedElsewhere(before, latest, home)) return "merged";
	return "removed";
}

function moduleOutcome(
	unit: UnitRef,
	pin: Tree,
	latest: Tree,
	renames: ReadonlyMap<string, string>,
) {
	const before = (pin.get(unit.path) ?? "").split("\n");
	const home = renames.get(unit.path) ?? unit.path;
	const text = latest.get(home);
	if (text === undefined)
		return absorbedElsewhere(before, latest, unit.path) ? "merged" : "removed";
	const after = text.split("\n");
	if (changed(before, after, publicDefs(before, true), publicDefs(after, true))) return "changed";
	return home !== unit.path ? "renamed" : "unchanged";
}

/** Outcome of one unit; `renames` maps a pin path to its latest path (from `git diff -M`). */
export function classifyUnit(
	unit: UnitRef,
	pin: Tree,
	latest: Tree,
	renames: ReadonlyMap<string, string> = new Map(),
): Outcome {
	return unit.owner === "module"
		? moduleOutcome(unit, pin, latest, renames)
		: classOutcome(unit, pin, latest, renames);
}

export const goneOrChanged = (outcome: Outcome): boolean => outcome !== "unchanged";

/** Subject or body language that marks a simplifying change (the ActRef-like signal). */
export const ACT_REF_PATTERN =
	/\b(inline|remove (the )?(wrapper|indirection|shim|proxy)|unwrap|simplif|collapse|merge (class|module)|flatten|dedup|consolidate (error|exception))/i;
