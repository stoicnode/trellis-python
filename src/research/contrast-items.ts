/**
 * Items for the real routed contrasts (research only, read-only). Both sides of a contrast are
 * re-located under their trees and built through the real triage and packet path (masking, spans,
 * no band, no detector summary), preamble off and on, with the harness's own `view` logic. A
 * partial exception-density violation packet gets the same span policy on its clean side: the
 * same top-level functions found by name, with the same partial note.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type TriageScan, triageRecordsIn } from "./aposd-triage.ts";
import { unitLine } from "./contrast-candidates.ts";
import { safeDir, safeFile } from "./contrast-paths.ts";
import { type Contrast, type ContrastSide, contrastSchema } from "./contrast-types.ts";
import {
	buildItem,
	type ItemFields,
	type Loaded,
	markShape,
	noSkips,
	partialOf,
	unitOf,
} from "./harness-items.ts";
import { correspondingSpans } from "./harness-items-injected.ts";
import type { Item, Pair } from "./model-harness.ts";

/** Where each side's `dir` is rooted: history pairs use the pin and tip trees, fixes their own. */
export interface ContrastRoots {
	preparedRoot?: string;
	latestRoot?: string;
	fixesRoot?: string;
}

export function rootOf(contrast: Contrast, side: "violation" | "clean", roots: ContrastRoots) {
	const root =
		contrast.source === "fixes"
			? roots.fixesRoot
			: side === "violation"
				? roots.preparedRoot
				: roots.latestRoot;
	if (root === undefined)
		throw new Error(
			contrast.source === "fixes"
				? "fixes contrasts need --fixes-root"
				: `history contrasts need ${side === "violation" ? "--prepared-root" : "--latest-root"}`,
		);
	return root;
}

export type Scans = Map<string, TriageScan>;

async function scanOf(dir: string, scans: Scans): Promise<TriageScan> {
	const known = scans.get(dir) ?? (await triageRecordsIn(dir));
	scans.set(dir, known);
	return known;
}

/** True when triage knows the unit (a class by name, or a module) in its tree. */
function known(scan: TriageScan, kind: Contrast["kind"], side: ContrastSide): boolean {
	return kind === "shallow-module"
		? scan.shallow.some((r) => r.path === side.path && r.className === side.owner)
		: scan.density.some((r) => r.path === side.path);
}

/**
 * A violation side must be a unit triage knows. A clean side may be one triage no longer records
 * (a module with no handlers left, a class that is no longer eligible) if the unit still exists.
 */
async function locatable(
	name: "violation" | "clean",
	scan: TriageScan,
	kind: Contrast["kind"],
	side: ContrastSide,
	dir: string,
): Promise<boolean> {
	if (known(scan, kind, side)) return true;
	if (name === "violation") return false;
	const text = await readFile(join(dir, side.path), "utf8").catch(() => undefined);
	return unitLine(text, kind === "shallow-module" ? side.owner : "module") !== null;
}

interface Built {
	violation: Item | null;
	clean: Item | null;
}

const idOf = (contrast: Contrast, side: string): string => `contrast:${contrast.pairId}:${side}`;

function fields(contrast: Contrast, side: "violation" | "clean"): ItemFields {
	return {
		id: idOf(contrast, side),
		source: "real-contrast",
		label: side === "violation" ? "yes" : "no",
		pairId: contrast.pairId,
		pairRole: side,
		holdout: contrast.heldout,
	};
}

/** A side's tree and unit file, only when both stay inside its root and the file is no symlink. */
async function safeSide(
	contrast: Contrast,
	name: "violation" | "clean",
	roots: ContrastRoots,
): Promise<string | null> {
	const dir = await safeDir(rootOf(contrast, name, roots), contrast[name].dir);
	if (dir === null) return null;
	return (await safeFile(dir, contrast[name].path)) === null ? null : dir;
}

/** Both items of one contrast, or null for a side that is not locatable in its tree. */
export async function buildContrast(
	contrast: Contrast,
	roots: ContrastRoots,
	scans: Scans,
): Promise<Built> {
	const dirs = {
		violation: await safeSide(contrast, "violation", roots),
		clean: await safeSide(contrast, "clean", roots),
	};
	if (dirs.violation === null || dirs.clean === null) return { violation: null, clean: null };
	const root = { violation: dirs.violation, clean: dirs.clean };
	const scan = {
		violation: await scanOf(root.violation, scans),
		clean: await scanOf(root.clean, scans),
	};
	const side = (name: "violation" | "clean") => contrast[name];
	for (const name of ["violation", "clean"] as const)
		if (!(await locatable(name, scan[name], contrast.kind, side(name), root[name])))
			return { violation: null, clean: null };
	const unit = (name: "violation" | "clean") =>
		unitOf(
			contrast.kind,
			side(name).path,
			contrast.kind === "shallow-module" ? side(name).owner : null,
		);
	const violation = await buildItem(
		root.violation,
		scan.violation,
		unit("violation"),
		fields(contrast, "violation"),
	);
	if (violation === null) return { violation: null, clean: null };
	const aligned =
		violation.view === "partial" && contrast.kind === "exception-density"
			? correspondingSpans(
					violation.spans ?? [],
					await readFile(join(root.violation, contrast.violation.path), "utf8"),
					await readFile(join(root.clean, contrast.clean.path), "utf8"),
					contrast.clean.path,
				)
			: null;
	const clean = await buildItem(
		root.clean,
		scan.clean,
		unit("clean"),
		fields(contrast, "clean"),
		aligned === null ? undefined : { spans: aligned, partial: partialOf(violation) },
	);
	return { violation, clean };
}

/** Real contrasts from a `contrasts.json`; an unlocatable pair is counted, never silently lost. */
export async function loadContrasts(path: string, roots: ContrastRoots): Promise<Loaded> {
	const contrasts = z.array(contrastSchema).parse(JSON.parse(await readFile(path, "utf8")));
	const scans: Scans = new Map();
	const items: Item[] = [];
	const pairs: Pair[] = [];
	const skipped = noSkips();
	for (const contrast of contrasts) {
		const built = await buildContrast(contrast, roots, scans);
		if (built.violation === null || built.clean === null) {
			skipped.unlocatable += 1;
			continue;
		}
		items.push(built.violation, built.clean);
		pairs.push({
			violation: built.violation.id,
			clean: built.clean.id,
			kind: contrast.kind,
			basis: `${contrast.source}: ${contrast.cluster}`,
			cluster: contrast.cluster,
			cleanCluster: `${contrast.clean.repo}:${contrast.clean.dir}/${contrast.clean.path}`,
		});
	}
	return { items, pairs: markShape(pairs, items), skipped };
}
