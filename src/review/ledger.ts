/**
 * Exemption ledger: exempt commits can hide a module's rot one small fix at a
 * time. Per module, count the run of consecutive exempt commits since the last
 * gated one; review is forced at 10 commits or when their lines reach 15% of
 * the module (a commit whose message has a design note counts as reviewed and
 * ends the run, so a forced module can be cleared) (share rule: at least 3 commits in a module of 50+ lines). A forced
 * module loses its exemption: a change that touches it is gated. Needs Git
 * history; without it the gate is per-diff only.
 */
import { type ChangedFile, changedLinesOf, classifyChange, hasDesignNote } from "./gate.ts";

export interface CommitDiff {
	sha: string;
	files: ChangedFile[];
	/** Full commit message; a `## Design note` in it counts as a review. */
	message?: string;
}

export interface LedgerEntry {
	path: string;
	exemptCommits: number;
	exemptLines: number;
	moduleLines: number;
	share: number;
	forced: boolean;
}

/** The share rule needs a run of at least `minShareCommits` in a module of at least `minModuleLines`. */
export const LEDGER_THRESHOLDS = {
	maxExemptCommits: 10,
	maxExemptShare: 0.15,
	minShareCommits: 3,
	minModuleLines: 50,
} as const;

interface Run {
	commits: number;
	lines: number;
	closed: boolean;
}

/** `commits` newest first; `moduleLines` is each module's current executable size. */
export function buildLedger(
	commits: readonly CommitDiff[],
	moduleLines: ReadonlyMap<string, number>,
): LedgerEntry[] {
	const runs = new Map<string, Run>();
	for (const commit of commits) {
		const exempt =
			classifyChange(commit.files).status === "exempt" && !hasDesignNote(commit.message ?? "");
		for (const file of commit.files.filter((f) => f.path.endsWith(".py"))) {
			const run = runs.get(file.path) ?? { commits: 0, lines: 0, closed: false };
			runs.set(file.path, run);
			if (run.closed) continue;
			if (!exempt) run.closed = true;
			else {
				run.commits += 1;
				run.lines += changedLinesOf(file);
			}
		}
	}
	return [...runs]
		.filter(([, run]) => run.commits > 0)
		.map(([path, run]): LedgerEntry => {
			const size = moduleLines.get(path) ?? 0;
			const share = size === 0 ? 0 : run.lines / size;
			return {
				path,
				exemptCommits: run.commits,
				exemptLines: run.lines,
				moduleLines: size,
				share,
				forced:
					run.commits >= LEDGER_THRESHOLDS.maxExemptCommits ||
					(run.commits >= LEDGER_THRESHOLDS.minShareCommits &&
						size >= LEDGER_THRESHOLDS.minModuleLines &&
						share >= LEDGER_THRESHOLDS.maxExemptShare),
			};
		})
		.sort((a, b) => (a.path < b.path ? -1 : 1));
}
