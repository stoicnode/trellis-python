/** One repository's survival run: units, matching, outcomes and the optional history arm. */

import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { TriageScan } from "./aposd-triage.ts";
import { categoriseDesignFix, pinBadness } from "./design-fix.ts";
import { type Matching, matchControls, type Unit, unitId, unitsOf } from "./survival.ts";
import type { UnitOutcome } from "./survival-analysis.ts";
import { actRefHits, type DeepenFn, renameMap } from "./survival-history.ts";
import { classifyUnit, goneOrChanged, type Tree } from "./survival-text.ts";

/** Which corpus a run belongs to and which window it measures; defaults keep the single-window shape. */
export interface RunMeta {
	/** Repository name without the window suffix. */
	repo: string;
	/** Window label (`24m`, `12m`, `3m`); `pin` for a single pin-to-latest run. */
	window: string;
	/** `manifest` (the calibration pins) or `extra` (survival-only repositories). */
	cohort: string;
	latestDate: string | null;
}

export const DEFAULT_META = (id: string): RunMeta => ({
	repo: id,
	window: "pin",
	cohort: "manifest",
	latestDate: null,
});

export interface RepoInput {
	/** Unique run key; with several windows it is `<repo>@<window>` so unit ids never collide. */
	id: string;
	meta?: RunMeta;
	/** Scope path inside the repository (`src/click`). */
	scope: string;
	remote: string;
	pin: string;
	pinDate: string;
	latestSha: string;
	pinTree: Tree;
	latestTree: Tree;
	scan: TriageScan;
	/** Triage of the latest tree; without it the design-fixed outcome is not computed. */
	latestScan?: TriageScan;
}

export interface RepoRun {
	id: string;
	meta: RunMeta;
	input: Pick<RepoInput, "remote" | "pin" | "pinDate" | "latestSha" | "scope">;
	/** Why the repository is excluded (pin equals latest), else null. */
	excluded: string | null;
	units: Unit[];
	matching: Matching;
	outcomes: Map<string, UnitOutcome>;
	/** Pin metric of every unit as a badness (higher is worse); units triage cannot measure are absent. */
	pinBadness: Map<string, number>;
	history: { available: boolean; reason: string | null; tip: string | null };
}

const NO_HISTORY = { available: false, reason: "history not requested", tip: null };

export async function evaluateRepo(
	input: RepoInput,
	options: { seed: string; deepen: DeepenFn | null; workDir: string },
): Promise<RepoRun> {
	const empty = { matched: [], unmatched: [] };
	const meta = input.meta ?? DEFAULT_META(input.id);
	const { remote, pin, pinDate, latestSha, scope } = input;
	const echo = { remote, pin, pinDate, latestSha, scope };
	if (input.pin === input.latestSha)
		return {
			id: input.id,
			meta,
			input: echo,
			excluded: "pin equals latest: no elapsed window",
			units: [],
			matching: empty,
			outcomes: new Map(),
			pinBadness: new Map(),
			history: NO_HISTORY,
		};
	const units = unitsOf(input.id, input.scan, input.pinTree);
	const matching = matchControls(units, options.seed);
	const deep =
		options.deepen === null
			? null
			: await options.deepen({
					remote: input.remote,
					pin: input.pin,
					pinDate: input.pinDate,
					workDir: options.workDir,
					name: input.id,
				});
	const tip = deep?.ok ? deep.tip : null;
	const renames =
		deep?.ok && tip !== null ? await renameMap(deep.root, input.pin, tip, input.scope) : new Map();
	const outcomes = new Map<string, UnitOutcome>();
	const involved: Unit[] = [
		...matching.matched.flatMap((m) => [m.unit, ...m.controls]),
		...matching.unmatched,
	];
	for (const unit of involved) {
		const outcome = classifyUnit(unit, input.pinTree, input.latestTree, renames);
		const actRef =
			deep?.ok && tip !== null
				? await actRefHits(
						deep.root,
						{ pin: input.pin, tip },
						`${input.scope}/${unit.path}`,
						unit.owner,
					)
				: null;
		const design =
			input.latestScan === undefined
				? undefined
				: categoriseDesignFix({
						unit,
						pin: input.pinTree,
						latest: input.latestTree,
						pinScan: input.scan,
						latestScan: input.latestScan,
						renames,
					});
		outcomes.set(unitId(unit), {
			outcome,
			goneOrChanged: goneOrChanged(outcome),
			actRef,
			...(design === undefined ? {} : { design }),
		});
	}
	return {
		id: input.id,
		meta,
		input: echo,
		excluded: null,
		units,
		matching,
		outcomes,
		pinBadness: new Map(
			units.flatMap((u) => {
				const b = pinBadness(u, input.pinTree, input.scan);
				return b === null ? [] : [[unitId(u), b] as [string, number]];
			}),
		),
		history: {
			available: deep?.ok === true,
			reason: deep === null ? NO_HISTORY.reason : deep.reason,
			tip,
		},
	};
}

/**
 * Every regular `.py` file under `root` keyed by its path relative to `root`. A symbolic link
 * (to a file or a directory) is never followed or read: an exported tree is untrusted data.
 */
export async function readPyTree(root: string): Promise<Map<string, string>> {
	const tree = new Map<string, string>();
	const walk = async (dir: string): Promise<void> => {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) await walk(full);
			else if (entry.isFile() && entry.name.endsWith(".py"))
				tree.set(relative(root, full), await Bun.file(full).text());
		}
	};
	await walk(root);
	return tree;
}
