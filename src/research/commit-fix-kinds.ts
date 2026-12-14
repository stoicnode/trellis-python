/**
 * Per-kind verdicts of one commit (research only). The four finding-only kinds are compared by the
 * analyzer's own unit identity across the parent and child versions of the touched files; the two
 * triaged kinds (shallow-module, exception-density) reuse the survival test's design-fix
 * categoriser unit by unit, so its move, reformat and count guards apply unchanged.
 */

import { classInHome, commentedOut, isDefined } from "./commit-fix-defs.ts";
import { renamedForwarder, stillForwards, stillThreaded } from "./commit-fix-disguise.ts";
import type { FindingKind, KindFinding, SideFacts } from "./commit-fix-facts.ts";
import {
	absorbed,
	COMMENTED,
	copyOfParent,
	REMOVED,
	type UnitList,
	unfixed,
} from "./commit-fix-guards.ts";
import { nameOf, pair } from "./commit-fix-pair.ts";
import type { CommitInput, FixKind, KindDelta, KindVerdict } from "./commit-fix-types.ts";
import type { AmbiguityPacket } from "./design-fix.ts";
import { type Category, categoriseDesignFix, movement } from "./design-fix.ts";
import { handlersRelocated } from "./design-fix-handlers.ts";
import { unitsOf } from "./survival.ts";
import { classifyUnit, classSpan } from "./survival-text.ts";

export interface KindOutcome {
	delta: KindDelta;
	/** Ambiguous units that carry a design-fix packet (triaged kinds only). */
	packets: AmbiguityPacket[];
}

const emptyDelta = (kind: FixKind): KindDelta => ({
	kind,
	verdict: "none",
	before: 0,
	after: 0,
	removed: 0,
	added: 0,
	moved: 0,
	uncertain: 0,
	paths: [],
	notes: [],
});

/** The verdict of a delta: a clean removal wins, a mix of removal and addition is uncertain. */
function verdictOf(d: KindDelta): KindVerdict {
	if (d.removed > 0 && d.added === 0) return "fixed";
	if (d.removed > 0 || d.uncertain > 0) return "ambiguous";
	return d.added > 0 ? "worsened" : "none";
}

function finish(d: KindDelta): KindDelta {
	return { ...d, verdict: verdictOf(d), paths: [...new Set(d.paths)].sort() };
}

const classDefined = (tree: ReadonlyMap<string, string>, name: string): boolean =>
	[...tree.values()].some((text) => classSpan(text, name) !== null);

/** What became of a finding that is no longer reported in a live place: a fix, a move, or neither. */
type Fate = "fixed" | "moved" | "uncertain" | "skip";

/** The defs a parent finding is about that no longer exist anywhere in the child. */
function lostDefs(p: KindFinding, input: CommitInput): string[] {
	const memberOfClass = p.kind === "pass-through-method" || p.kind === "pass-through-class";
	const cls = memberOfClass ? p.className : null;
	return p.defs.filter(
		(name) => ![...input.child.values()].some((text) => isDefined(text, name, cls)),
	);
}
/** The code of a finding's own lines became comments in the child's version of its file. */
function commentedFinding(p: KindFinding, input: CommitInput): boolean {
	const lines = (input.parent.get(p.path) ?? "").split("\n").slice(p.line - 1, p.endLine);
	const after = input.child.get(input.renames.get(p.path) ?? p.path) ?? "";
	return commentedOut(lines, after, input.parent.get(p.path) ?? "", input.child);
}

function fateOfGone(p: KindFinding, input: CommitInput): [Fate, string] {
	const home = input.renames.get(p.path) ?? p.path;
	if (input.child.has(home) && commentedFinding(p, input)) return ["skip", COMMENTED];
	if (p.kind === "pass-through-class") return fateOfClass(p, input);
	if (!input.child.has(home)) return ["skip", `${p.path} was deleted with the finding (removal)`];
	if (p.className !== null && !classDefined(input.child, p.className))
		return ["skip", `${p.className} is gone: judged at class level`];
	if (p.kind === "repeated-handler" && handlersRelocated(p.path, input.parent, input.child, home))
		return ["moved", "the handlers reappear in other files"];
	return fateOfVanished(p, input, home);
}

/** The fate of a finding whose file and class survive and whose handlers did not move. */
function fateOfVanished(p: KindFinding, input: CommitInput, home: string): [Fate, string] {
	const name = nameOf(p.owner);
	if (stillThreaded(p, input))
		return ["skip", `${name} is still passed through the same chain: not a fix`];
	const lost = lostDefs(p, input);
	const renamed = p.kind === "pass-through-method" && lost.length > 0 && renamedForwarder(p, input);
	if (typeof renamed === "string") return ["moved", `${lost.join(", ")} was renamed to ${renamed}`];
	if (lost.length > 0 && !absorbed(p.path, lost, input)) return ["skip", REMOVED(lost)];
	if (p.kind === "pass-through-method" && stillDefined(p, input.child.get(home) ?? ""))
		return stillForwards(p, input)
			? ["skip", `${name} still forwards: a forwarder that gained arguments is not a fix`]
			: ["uncertain", `${name} is no longer a forwarder but still exists`];
	return ["fixed", `${p.kind} ${name} is gone from ${home}`];
}

function stillDefined(p: KindFinding, text: string): boolean {
	return new RegExp(`^\\s*(?:async\\s+)?def\\s+${nameOf(p.owner)}\\b`, "m").test(text);
}

/** A pass-through class that is gone: Inline Class when absorbed, never when merely renamed. */
function fateOfClass(p: KindFinding, input: CommitInput): [Fate, string] {
	const name = p.className ?? nameOf(p.owner);
	if (classDefined(input.child, name))
		return ["skip", `${name} still exists: judged by its forwarders (pass-through-method)`];
	const ref = { path: p.path, owner: name };
	const outcome = classifyUnit(ref, input.parent, input.child, input.renames);
	if (outcome !== "merged") {
		const same =
			outcome === "removed"
				? classInHome(input.parent, input.child, input.renames, p.path, name)
				: null;
		if (same === "inlined")
			return ["fixed", `${name} was inlined into the same file (Inline Class evidence)`];
		if (same === "renamed") return ["moved", `${name} was renamed within its file`];
		return ["skip", `${name} was removed with no absorption evidence`];
	}
	const none = { shallow: [], density: [] };
	const unit = { repository: input.repository, kind: "shallow-module" as const, ...ref };
	const verdict = categoriseDesignFix({
		unit,
		pin: input.parent,
		latest: input.child,
		pinScan: none,
		latestScan: none,
		renames: input.renames,
	});
	return verdict.category === "fixed"
		? ["fixed", `${name} was absorbed elsewhere (Inline Class evidence)`]
		: ["moved", verdict.evidence.note];
}

/** Whether a surviving, sized finding shrank by the design margin (a repeated body, a chain). */
function shrank(p: KindFinding, c: KindFinding): "better" | "near" | null {
	if (p.size === null || c.size === null) return null;
	const move = movement(p.size, c.size, "lower");
	return move === "better" ? "better" : move === "near-better" ? "near" : null;
}

/** Count a surviving finding that shrank, unless the shrinking was a removal in disguise. */
function shrunkBy(d: KindDelta, p: KindFinding, c: KindFinding, input: CommitInput): void {
	const s = shrank(p, c);
	if (s === null) return;
	const lost = lostDefs(p, input);
	const note = commentedFinding(p, input)
		? COMMENTED
		: lost.length > 0 && !absorbed(p.path, lost, input)
			? REMOVED(lost)
			: null;
	if (note !== null) {
		d.notes.push(note);
		return;
	}
	d[s === "better" ? "removed" : "uncertain"]++;
	d.paths.push(p.path);
	d.notes.push(`${nameOf(p.owner)} shrank ${p.size} to ${c.size}`);
}

/** The delta of one finding-only kind. */
export function findingKindDelta(
	kind: FindingKind,
	parent: SideFacts,
	child: SideFacts,
	input: CommitInput,
): KindDelta {
	const sets = pair(parent, child, kind, input.renames);
	const d = emptyDelta(kind);
	d.before = parent.findings.filter((f) => f.kind === kind).length;
	d.after = child.findings.filter((f) => f.kind === kind).length;
	d.moved = sets.moved.length;
	d.added = sets.added.length;
	for (const [p, c] of sets.survived) shrunkBy(d, p, c, input);
	for (const p of sets.gone) {
		const [fate, note] = fateOfGone(p, input);
		if (fate === "skip") d.notes.push(note);
		else {
			const slot = { fixed: "removed", moved: "moved", uncertain: "uncertain" } as const;
			d[slot[fate]]++;
			if (fate !== "moved") d.paths.push(p.path);
			d.notes.push(note);
		}
	}
	return finish(d);
}

/** The delta of shallow-module: every non-exempt parent class through the design-fix categoriser. */
export function shallowDelta(parent: SideFacts, child: SideFacts, input: CommitInput): KindOutcome {
	const d = emptyDelta("shallow-module");
	const packets: AmbiguityPacket[] = [];
	const live = (r: SideFacts["scan"]["shallow"][number]) => r.triage.band !== "exempt";
	d.before = parent.scan.shallow.filter(live).length;
	d.after = child.scan.shallow.filter(live).length;
	const units = unitsOf(input.repository, parent.scan, input.parent).filter(
		(u) => u.kind === "shallow-module" && u.band !== "exempt",
	);
	record(d, packets, units, parent, child, input);
	const known = new Set(parent.scan.shallow.map((r) => r.className));
	for (const r of child.scan.shallow.filter(live)) {
		const body = classSpan(input.child.get(r.path) ?? "", r.className) ?? [];
		if (!known.has(r.className) && !copyOfParent(body, input.parent)) d.added++;
	}
	return { delta: finish(d), packets };
}

/** Which delta counter a design-fix category feeds (the others feed none). */
const SLOTS: Partial<Record<Category, "removed" | "uncertain" | "added">> = {
	fixed: "removed",
	ambiguous: "uncertain",
	worsened: "added",
};

function record(
	d: KindDelta,
	packets: AmbiguityPacket[],
	units: UnitList,
	parent: SideFacts,
	child: SideFacts,
	input: CommitInput,
): void {
	for (const unit of units) {
		const r = categoriseDesignFix({
			unit,
			pin: input.parent,
			latest: input.child,
			pinScan: parent.scan,
			latestScan: child.scan,
			renames: input.renames,
		});
		const barred = unfixed(unit, r, parent, child, input);
		const name = unit.owner === "module" ? unit.path : unit.owner;
		if (barred !== null) {
			d.notes.push(`${name}: ${barred}`);
			continue;
		}
		const slot = SLOTS[r.category];
		if (slot !== undefined) {
			d[slot]++;
			d.notes.push(`${name}: ${r.evidence.note}`);
		}
		if (r.category === "unrelated-change" && r.evidence.latestPath !== null) d.moved++;
		if (r.category === "fixed" || r.category === "ambiguous") d.paths.push(unit.path);
		if (r.packet !== null) packets.push(r.packet);
	}
}

/** The delta of exception-density: every non-exempt parent module, plus new flagged modules. */
export function densityDelta(parent: SideFacts, child: SideFacts, input: CommitInput): KindOutcome {
	const d = emptyDelta("exception-density");
	const packets: AmbiguityPacket[] = [];
	const live = (r: SideFacts["scan"]["density"][number]) => r.triage.band !== "exempt";
	d.before = parent.scan.density.filter(live).length;
	d.after = child.scan.density.filter(live).length;
	const units = unitsOf(input.repository, parent.scan, input.parent).filter(
		(u) => u.kind === "exception-density" && u.band !== "exempt",
	);
	record(d, packets, units, parent, child, input);
	const known = new Set([...parent.scan.density.map((r) => r.path), ...input.renames.values()]);
	for (const r of child.scan.density.filter(live)) {
		const body = (input.child.get(r.path) ?? "").split("\n");
		if (!known.has(r.path) && !copyOfParent(body, input.parent)) d.added++;
	}
	return { delta: finish(d), packets };
}
