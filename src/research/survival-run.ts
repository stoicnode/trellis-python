/** One repository's survival run: units, matching, outcomes and the optional history arm. */

import type { TriageScan } from "./aposd-triage.ts";
import { type Matching, matchControls, type Unit, unitId, unitsOf } from "./survival.ts";
import type { UnitOutcome } from "./survival-analysis.ts";
import { actRefHits, type DeepenFn, renameMap } from "./survival-history.ts";
import { classifyUnit, goneOrChanged, type Tree } from "./survival-text.ts";

export interface RepoInput {
	id: string;
	/** Scope path inside the repository (`src/click`). */
	scope: string;
	remote: string;
	pin: string;
	pinDate: string;
	latestSha: string;
	pinTree: Tree;
	latestTree: Tree;
	scan: TriageScan;
}

export interface RepoRun {
	id: string;
	/** Why the repository is excluded (pin equals latest), else null. */
	excluded: string | null;
	units: Unit[];
	matching: Matching;
	outcomes: Map<string, UnitOutcome>;
	history: { available: boolean; reason: string | null; tip: string | null };
}

const NO_HISTORY = { available: false, reason: "history not requested", tip: null };

export async function evaluateRepo(
	input: RepoInput,
	options: { seed: string; deepen: DeepenFn | null; workDir: string },
): Promise<RepoRun> {
	const empty = { matched: [], unmatched: [] };
	if (input.pin === input.latestSha)
		return {
			id: input.id,
			excluded: "pin equals latest: no elapsed window",
			units: [],
			matching: empty,
			outcomes: new Map(),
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
		outcomes.set(unitId(unit), { outcome, goneOrChanged: goneOrChanged(outcome), actRef });
	}
	return {
		id: input.id,
		excluded: null,
		units,
		matching,
		outcomes,
		history: {
			available: deep?.ok === true,
			reason: deep === null ? NO_HISTORY.reason : deep.reason,
			tip,
		},
	};
}

/** Every `.py` file under `root` keyed by its path relative to `root`. */
export async function readPyTree(root: string): Promise<Map<string, string>> {
	const tree = new Map<string, string>();
	for await (const path of new Bun.Glob("**/*.py").scan({ cwd: root, onlyFiles: true }))
		tree.set(path, await Bun.file(`${root}/${path}`).text());
	return tree;
}
