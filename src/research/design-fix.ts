/**
 * Design-fix categoriser for the survival test (research only; no model, no scoring input): did a
 * unit's own APOSD rule metric move to the healthy side between the pin and the latest checkout,
 * by a design change, rather than merely churn? The outcome is defined by metric movement only, so
 * it applies identically to flagged cases and exempt controls. The triage band is recorded as
 * evidence and never enters the verdict: only a flagged case can still be flagged, so a band rule
 * would treat the arms differently. Units the rules cannot settle become `ambiguous` and carry a
 * model packet (the packet is only data here: nothing in this module calls a model).
 */

import type { Triage } from "../metrics/aposd-types.ts";
import type { TriageScan } from "./aposd-triage.ts";
import { handlersRelocated } from "./design-fix-handlers.ts";
import {
	CATEGORIES,
	type Category,
	DESIGN_MARGIN,
	type Direction,
	guarded,
	guardedBy,
	type Measured,
	type Movement,
	movement,
	NEAR_MARGIN_SHARE,
	normalisedContent,
	verdict,
} from "./design-fix-movement.ts";
import type { Band, Unit, UnitKind } from "./survival.ts";
import {
	absorbingFile,
	classifyUnit,
	classSpan,
	MERGE_SHARE,
	moduleSloc,
	normalise,
	type Outcome,
	type Tree,
} from "./survival-text.ts";

export interface DesignEvidence {
	/** Rule name and the problem it stands for. */
	rule: string;
	metric: string;
	before: number | null;
	after: number | null;
	bandBefore: Band | null;
	bandAfter: Band | null;
	/** The gone-or-changed outcome class of the unit between the two trees. */
	outcome: Outcome;
	movement: Movement | null;
	/** The latest path of a surviving unit, or the file that absorbed a removed one. */
	latestPath: string | null;
	note: string;
}

export interface DesignFix {
	category: Category;
	evidence: DesignEvidence;
	/** Present exactly when the category is `ambiguous`. */
	packet: AmbiguityPacket | null;
}

export interface DesignInput {
	unit: Pick<Unit, "repository" | "kind" | "path" | "owner">;
	pin: Tree;
	latest: Tree;
	pinScan: TriageScan;
	latestScan: TriageScan;
	/** Pin path to latest path (from `git diff -M`). */
	renames: ReadonlyMap<string, string>;
}

interface KindRule {
	name: string;
	/** The design problem the question names. */
	problem: string;
	metric: string;
	direction: Direction;
	/** Whether a unit absorbed into another file is a fix of this problem (Inline Class). */
	absorbedIsFix: boolean;
	measure(input: DesignInput, scan: "pin" | "latest", home: string | null): Measured | null;
	/** Whether a reading that looks like a fix only moved the measured thing to another file. */
	relocated?(input: DesignInput, home: string | null): boolean;
}

const bandOf = (triage: Triage): Band => triage.band;

const SHALLOW: KindRule = {
	name: "shallow-module",
	problem: "a shallow class (an interface about as large as the work it hides)",
	metric: "depthRatio (closure sloc per public method and caller parameter)",
	direction: "higher",
	absorbedIsFix: true,
	measure({ unit, pin, latest, pinScan, latestScan }, scan, home) {
		const records = (scan === "pin" ? pinScan : latestScan).shallow;
		const same = records.filter((r) => r.className === unit.owner);
		const here = same.find((r) => r.path === (home ?? unit.path));
		const found = here ?? (scan === "latest" && same.length === 1 ? same[0] : undefined);
		if (found === undefined) return null;
		const f = found.facts;
		return {
			value: f.depthRatio,
			count: null,
			shape: `${f.publicMethods}/${f.interfaceParams}/${f.restDecisions}`,
			content: normalisedContent(
				classSpan((scan === "pin" ? pin : latest).get(found.path) ?? "", unit.owner) ?? [],
			),
			band: bandOf(found.triage),
			path: found.path,
		};
	},
};

const DENSITY: KindRule = {
	name: "exception-density",
	problem: "exception-handling density (special cases the interface could define away)",
	metric: "handler density (try/except handlers per module sloc)",
	direction: "lower",
	absorbedIsFix: false,
	relocated: ({ unit, pin, latest }, home) => handlersRelocated(unit.path, pin, latest, home),
	measure({ unit, pin, latest, pinScan, latestScan }, scan, home) {
		const path = scan === "pin" ? unit.path : (home ?? unit.path);
		const record = (scan === "pin" ? pinScan : latestScan).density.find((r) => r.path === path);
		const sloc = moduleSloc((scan === "pin" ? pin : latest).get(path) ?? "");
		if (record === undefined || sloc === 0) return null;
		return {
			value: record.facts.handlers / sloc,
			count: record.facts.handlers,
			shape: null,
			band: bandOf(record.triage),
			path,
		};
	},
};

/**
 * One rule per survival unit kind. The record is exhaustive over `UnitKind`, so adding a kind (for
 * example pass-through-method, pass-through-variable, pass-through-class or repeated-handler) to the
 * survival units fails the typecheck until its rule is written here. The survival units come from
 * the shallow-module and exception-density triage records only, so those are the two rules.
 */
export const KIND_RULES: Record<UnitKind, KindRule> = {
	"shallow-module": SHALLOW,
	"exception-density": DENSITY,
};

function evidenceOf(rule: KindRule, outcome: Outcome, note: string): DesignEvidence {
	return {
		rule: rule.name,
		metric: rule.metric,
		before: null,
		after: null,
		bandBefore: null,
		bandAfter: null,
		outcome,
		movement: null,
		latestPath: null,
		note,
	};
}

/** The latest home of a surviving unit: its renamed path, else the only other file defining it. */
function homeOf(input: DesignInput): string | null {
	const { unit, latest, renames } = input;
	const home = renames.get(unit.path) ?? unit.path;
	if (unit.owner === "module") return latest.has(home) ? home : null;
	if (classSpan(latest.get(home) ?? "", unit.owner) !== null) return home;
	const elsewhere = [...latest].filter(([, text]) => classSpan(text, unit.owner) !== null);
	return elsewhere.length === 1 ? (elsewhere[0]?.[0] ?? null) : null;
}

/** The unit's lines are the same at its latest home (the outcome rule is looser than this). */
function sameText(input: DesignInput): boolean {
	const home = homeOf(input);
	if (home === null) return false;
	const text = input.latest.get(home) ?? "";
	const now =
		input.unit.owner === "module" ? text.split("\n") : (classSpan(text, input.unit.owner) ?? []);
	return unitLines(input).join("\n") === now.join("\n");
}

function unitLines(input: DesignInput): string[] {
	const text = input.pin.get(input.unit.path) ?? "";
	return input.unit.owner === "module"
		? text.split("\n")
		: (classSpan(text, input.unit.owner) ?? []);
}

/** Lines of each snippet a packet carries; a longer unit is cut and says so. */
export const SNIPPET_LINES = 60;

export interface Snippet {
	path: string;
	text: string;
	/** Whether the unit was cut at `SNIPPET_LINES`. */
	truncated: boolean;
}

/** One yes/no question for a model, with the deterministic evidence that could not settle it. */
export interface AmbiguityPacket {
	repository: string;
	kind: UnitKind;
	path: string;
	owner: string;
	question: string;
	evidence: DesignEvidence;
	before: Snippet;
	/** Null when the unit has no latest text (it was absorbed or its record vanished). */
	after: Snippet | null;
}

function snippet(path: string, text: string, owner: string): Snippet {
	const lines = owner === "module" ? text.split("\n") : (classSpan(text, owner) ?? []);
	return {
		path,
		text: lines.slice(0, SNIPPET_LINES).join("\n"),
		truncated: lines.length > SNIPPET_LINES,
	};
}

function ambiguityPacket(input: DesignInput, problem: string, evidence: DesignEvidence) {
	const { unit, pin, latest } = input;
	const at = evidence.latestPath ?? homeOf(input);
	const after = at === null ? undefined : latest.get(at);
	return {
		repository: unit.repository,
		kind: unit.kind,
		path: unit.path,
		owner: unit.owner,
		question: `Did this change fix ${problem}? Answer yes or no.`,
		evidence,
		before: snippet(unit.path, pin.get(unit.path) ?? "", unit.owner),
		after: at === null || after === undefined ? null : snippet(at, after, unit.owner),
	} satisfies AmbiguityPacket;
}

/** The packets of every ambiguous result as JSON Lines (empty string when there are none). */
export function packetsJsonl(results: readonly DesignFix[]): string {
	return results
		.flatMap((r) => (r.packet === null ? [] : [`${JSON.stringify(r.packet)}\n`]))
		.join("");
}

function result(input: DesignInput, rule: KindRule, category: Category, e: DesignEvidence) {
	const packet = category === "ambiguous" ? ambiguityPacket(input, rule.problem, e) : null;
	return { category, evidence: e, packet };
}

/** Outcomes that need no metric: untouched, deleted, or absorbed into another file. */
function shortcut(input: DesignInput, rule: KindRule, outcome: Outcome): DesignFix | null {
	const { unit, latest, renames } = input;
	const plain = (note: string) => evidenceOf(rule, outcome, note);
	if (outcome === "unchanged" && sameText(input))
		return result(
			input,
			rule,
			"unchanged",
			plain("text identical at the pin and the latest checkout"),
		);
	if (outcome === "removed")
		return result(
			input,
			rule,
			"removed",
			plain("gone with no absorption evidence (feature removal)"),
		);
	if (outcome !== "merged") return null;
	const into = absorbingFile(unitLines(input), latest, renames.get(unit.path) ?? unit.path);
	const where = into ?? "another file";
	const copy = rule.absorbedIsFix ? heldByNewClass(input, into) : null;
	if (copy !== null)
		return result(input, rule, "unrelated-change", {
			...plain(`a class new in ${copy} holds the body: a renamed or moved copy, not Inline Class`),
			latestPath: copy,
		});
	const note = rule.absorbedIsFix
		? `absorbed into ${where}: Inline Class evidence`
		: `absorbed into ${where}: the handler metric cannot be attributed across files`;
	return result(input, rule, rule.absorbedIsFix ? "fixed" : "ambiguous", {
		...plain(note),
		latestPath: into,
	});
}

/**
 * A class of the absorbing file that is not a class of the pin and holds at least `MERGE_SHARE` of
 * the body is the same class under a new name (rename plus move). Inline Class spreads the body
 * into functions or into a class that already existed.
 */
function heldByNewClass(input: DesignInput, into: string | null): string | null {
	const body = new Set(normalise(unitLines(input)));
	if (body.size === 0) return null;
	const skip = input.renames.get(input.unit.path) ?? input.unit.path;
	const atPin = classNames([...input.pin.values()]);
	const files = [...input.latest].filter(([p]) => (into === null ? p !== skip : p === into));
	for (const [path, text] of files)
		for (const name of classNames([text]))
			if (!atPin.has(name) && shares(body, classSpan(text, name) ?? [])) return path;
	return null;
}

function classNames(sources: readonly string[]): Set<string> {
	const names = new Set<string>();
	for (const source of sources)
		for (const m of source.matchAll(/^\s*class\s+(\w+)/gm)) names.add(m[1] ?? "");
	return names;
}

/** The lines hold at least `MERGE_SHARE` of the body. */
function shares(body: ReadonlySet<string>, lines: readonly string[]): boolean {
	const there = new Set(normalise(lines));
	let hit = 0;
	for (const line of body) if (there.has(line)) hit++;
	return hit / body.size >= MERGE_SHARE;
}

/** The note of an ambiguous unit whose triage record is gone at the latest checkout. */
export const VANISHED_NOTE =
	"the unit survives but triage no longer records it (metric unmeasurable)";

function settle(input: DesignInput, rule: KindRule): DesignFix {
	const { unit, pin, latest, renames } = input;
	const outcome = classifyUnit(unit, pin, latest, renames);
	const quick = shortcut(input, rule, outcome);
	if (quick !== null) return quick;
	const before = rule.measure(input, "pin", null);
	const after = rule.measure(input, "latest", homeOf(input));
	if (before === null || after === null) {
		const why = before === null ? "the unit has no triage record at the pin" : VANISHED_NOTE;
		return result(input, rule, "ambiguous", evidenceOf(rule, outcome, why));
	}
	const raw = movement(before.value, after.value, rule.direction);
	const [move, guard] = guardedBy(raw, before, after);
	const [verdictCategory, verdictNote] =
		guard === null
			? verdict(move)
			: ([
					"unrelated-change",
					`metric crossed the margin (${raw}) but the ${guard} flattened it`,
				] as const);
	const moved = verdictCategory === "fixed" && rule.relocated?.(input, after.path) === true;
	const note = moved
		? "the handlers that left the module reappear in other files: a move, not a fix"
		: verdictNote;
	const unchanged = verdictCategory === "unrelated-change" && outcome === "unchanged";
	const category: Category = moved ? "unrelated-change" : unchanged ? "unchanged" : verdictCategory;
	return result(input, rule, category, {
		...evidenceOf(rule, outcome, note),
		before: before.value,
		after: after.value,
		bandBefore: before.band,
		bandAfter: after.band,
		movement: move,
		latestPath: after.path,
	});
}

/** Categorise one unit between the pin and the latest checkout. */
export function categoriseDesignFix(input: DesignInput): DesignFix {
	return settle(input, KIND_RULES[input.unit.kind]);
}

/**
 * The pin metric of a unit as a badness (higher is worse, whichever way the metric points), or
 * null when triage has no record of it: what the baseline-matched sensitivity row orders by.
 */
export function pinBadness(unit: DesignInput["unit"], pin: Tree, scan: TriageScan): number | null {
	const rule = KIND_RULES[unit.kind];
	const input = { unit, pin, latest: pin, pinScan: scan, latestScan: scan, renames: new Map() };
	const measured = rule.measure(input, "pin", null);
	if (measured === null) return null;
	return rule.direction === "higher" ? -measured.value : measured.value;
}

export {
	CATEGORIES,
	type Category,
	DESIGN_MARGIN,
	guarded,
	guardedBy,
	type Measured,
	type Movement,
	movement,
	NEAR_MARGIN_SHARE,
	normalisedContent,
	verdict,
};
