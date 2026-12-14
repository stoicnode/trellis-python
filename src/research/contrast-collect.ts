/**
 * Collects Source A candidates from survival runs (research only): reads each run's old-pin and
 * tip trees back from the exported tree root, asks git (hardened, read-only) for the pin-to-tip
 * renames, and keeps one pair per unit at its oldest pin.
 */
import { join } from "node:path";
import {
	type Candidate,
	candidatesForRun,
	oldestPerUnit,
	type Skips,
} from "./contrast-candidates.ts";
import { renameMap } from "./survival-history.ts";
import { type RepoRun, readPyTree } from "./survival-run.ts";

export type RenamesFn = (run: RepoRun, cloneRoot: string) => Promise<Map<string, string>>;

/** Renames between the run's pin and the tip, from the repository's blobless clone. */
export const gitRenames: RenamesFn = (run, cloneRoot) =>
	renameMap(join(cloneRoot, run.meta.repo), run.input.pin, run.input.latestSha, run.input.scope);

export interface Collected {
	/** One candidate per unit (oldest pin kept). */
	candidates: Candidate[];
	/** Every candidate before keeping one per unit. */
	before: number;
	skips: Skips;
}

export async function collectCandidates(
	runs: readonly RepoRun[],
	options: {
		treeRoot: string;
		cloneRoot: string;
		heldout: ReadonlySet<string>;
		renames?: RenamesFn;
	},
): Promise<Collected> {
	const all: Candidate[] = [];
	const skips: Skips = { noTarget: 0, ambiguousMerge: 0 };
	const renames = options.renames ?? gitRenames;
	for (const run of runs) {
		if (run.excluded !== null) continue;
		const { repo, window } = run.meta;
		const { scope } = run.input;
		const found = candidatesForRun(
			run,
			{
				pin: await readPyTree(join(options.treeRoot, repo, window, scope)),
				latest: await readPyTree(join(options.treeRoot, repo, "tip", scope)),
				renames: await renames(run, options.cloneRoot),
			},
			options.heldout,
		);
		all.push(...found.candidates);
		skips.noTarget += found.skips.noTarget;
		skips.ambiguousMerge += found.skips.ambiguousMerge;
	}
	return { candidates: oldestPerUnit(all), before: all.length, skips };
}
