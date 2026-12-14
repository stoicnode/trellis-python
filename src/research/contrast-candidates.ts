/**
 * Source A of the real routed contrasts (research only): units that triage flagged or routed to a
 * model at an old pin and that still exist at the latest tip with a substantially changed body
 * (the survival outcome `changed`), paired BEFORE (the pin) with AFTER (the tip, found by name and
 * path through the rename map). A merged exception-density module counts only when exactly one tip
 * file absorbs it. Unflagged units that changed are controls, never contrasts.
 */
import { createHash } from "node:crypto";
import type { Contrast, ContrastSide } from "./contrast-types.ts";
import type { Unit } from "./survival.ts";
import { unitId } from "./survival.ts";
import type { RepoRun } from "./survival-run.ts";
import { normalise, type Tree } from "./survival-text.ts";
import { parse } from "./violation-injectors.ts";

/** What a run's outcomes were judged against: the two trees and the pin-to-tip rename map. */
export interface RunContext {
	pin: Tree;
	latest: Tree;
	renames: ReadonlyMap<string, string>;
}

export interface Skips {
	/** The tip unit could not be located (path or class absent, or unparsable). */
	noTarget: number;
	/** Merged away, but not into exactly one module (or a class: no unit to name). */
	ambiguousMerge: number;
}

export interface Candidate {
	contrast: Contrast;
	pinDate: string;
}

const MERGE_SHARE = 0.6;

/** The single tip file that holds at least 60% of the module's lines, or null (none or several). */
export function mergeTarget(before: readonly string[], latest: Tree, skip: string): string | null {
	const body = new Set(normalise(before));
	if (body.size < 3) return null;
	const hits: string[] = [];
	for (const [path, text] of latest) {
		if (path === skip) continue;
		const there = new Set(normalise(text.split("\n")));
		let shared = 0;
		for (const line of body) if (there.has(line)) shared += 1;
		if (shared / body.size >= MERGE_SHARE) hits.push(path);
	}
	return hits.length === 1 ? (hits[0] ?? null) : null;
}

/** First line of the unit in `text`: its class, or 1 for a module; null when it is not there. */
export function unitLine(text: string | undefined, owner: string): number | null {
	if (text === undefined) return null;
	if (owner === "module") return 1;
	const found = parse(text)?.classes.find((c) => c.name === owner);
	return found?.range.start.line ?? null;
}

const idOf = (...parts: string[]): string =>
	createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 12);

interface Located {
	path: string;
	via: "changed" | "merged";
}

/** Where the changed or merged unit lives at the tip, or null. */
function target(unit: Unit, outcome: string, ctx: RunContext): Located | "ambiguous" | null {
	const home = ctx.renames.get(unit.path) ?? unit.path;
	if (outcome === "changed") return { path: home, via: "changed" };
	if (outcome !== "merged") return null;
	if (unit.owner !== "module") return "ambiguous";
	const into = mergeTarget((ctx.pin.get(unit.path) ?? "").split("\n"), ctx.latest, home);
	return into === null ? "ambiguous" : { path: into, via: "merged" };
}

function sideOf(run: RepoRun, tree: string, path: string, owner: string, line: number) {
	return {
		repo: run.meta.repo,
		dir: `${run.meta.repo}/${tree}/${run.input.scope}`,
		path,
		owner,
		line,
	} satisfies ContrastSide;
}

/** Candidate contrasts of one repository window, plus what could not be paired and why. */
export function candidatesForRun(
	run: RepoRun,
	ctx: RunContext,
	heldout: ReadonlySet<string>,
): { candidates: Candidate[]; skips: Skips } {
	const candidates: Candidate[] = [];
	const skips: Skips = { noTarget: 0, ambiguousMerge: 0 };
	if (run.excluded !== null) return { candidates, skips };
	for (const unit of run.units) {
		const outcome = run.outcomes.get(unitId(unit))?.outcome;
		if (unit.band === "exempt" || outcome === undefined) continue;
		const where = target(unit, outcome, ctx);
		if (where === "ambiguous") skips.ambiguousMerge += 1;
		if (where === null || where === "ambiguous") continue;
		const before = unitLine(ctx.pin.get(unit.path), unit.owner);
		const after = unitLine(ctx.latest.get(where.path), unit.owner);
		if (before === null || after === null) {
			skips.noTarget += 1;
			continue;
		}
		candidates.push({
			pinDate: run.input.pinDate,
			contrast: {
				pairId: `pc-${idOf(run.meta.repo, run.input.scope, unit.path, unit.owner, unit.kind, run.input.pin)}`,
				kind: unit.kind,
				source: "history",
				cluster: `${run.meta.repo}:${run.input.scope}/${unit.path}`,
				heldout: heldout.has(run.meta.repo),
				violation: {
					...sideOf(run, run.meta.window, unit.path, unit.owner, before),
					band: unit.band,
				},
				clean: sideOf(run, "tip", where.path, unit.owner, after),
				meta: {
					window: run.meta.window,
					cohort: run.meta.cohort,
					pin: run.input.pin,
					tip: run.input.latestSha,
					via: where.via,
				},
			},
		});
	}
	return { candidates, skips };
}

/** One pair per tip unit (renames across windows included), keeping the oldest pin (ties by commit), in a stable order. */
export function oldestPerUnit(candidates: readonly Candidate[]): Candidate[] {
	const best = new Map<string, Candidate>();
	for (const c of candidates) {
		const { violation, clean, kind } = c.contrast;
		// The tip unit is the identity: the same unit under an older name is still one unit.
		const key = `${clean.repo}\0${clean.dir}\0${clean.path}\0${violation.owner}\0${kind}`;
		const held = best.get(key);
		const older =
			held === undefined ||
			Date.parse(c.pinDate) < Date.parse(held.pinDate) ||
			(c.pinDate === held.pinDate && (c.contrast.meta.pin ?? "") < (held.contrast.meta.pin ?? ""));
		if (older) best.set(key, c);
	}
	return [...best.values()].sort((a, b) => (a.contrast.pairId < b.contrast.pairId ? -1 : 1));
}
