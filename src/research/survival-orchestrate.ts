/**
 * Runs the survival test for one repository across several windows from a single blobless clone
 * (research only). The old pin of each window is the newest commit at or before a date offset
 * from the reference commit (the manifest pin, or the commit three months before the tip for
 * survival-only repositories); triage runs on that old tree, outcomes are read at the tip.
 */

import { join } from "node:path";
import { z } from "zod";
import { type TriageScan, triageRecordsIn } from "./aposd-triage.ts";
import {
	cloneBlobless,
	commitAtOrBefore,
	commitInfo,
	commitSchema,
	exportScope,
	type FetchFailure,
	type GitRunner,
	hardenedGit,
	monthsBefore,
	remoteSchema,
	repoIdSchema,
	scopeSchema,
} from "./survival-fetch.ts";
import type { DeepenFn } from "./survival-history.ts";
import { evaluateRepo, type RepoRun, readPyTree } from "./survival-run.ts";

/** A repository to test; every field is validated before it reaches git or a path. */
export const repoSpecSchema = z.object({
	id: repoIdSchema,
	remote: remoteSchema,
	cohort: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
	scopes: z.array(scopeSchema).min(1),
	/** Reference commit (the manifest pin); survival-only repositories derive it from the tip. */
	pin: commitSchema.nullable(),
});

export type RepoSpec = z.infer<typeof repoSpecSchema>;

export interface WindowSpec {
	label: string;
	/** Months before the reference commit; 0 uses the reference commit itself. */
	months: number;
}

export const DEFAULT_WINDOWS: readonly WindowSpec[] = [
	{ label: "24m", months: 24 },
	{ label: "12m", months: 12 },
	{ label: "3m", months: 0 },
];

/** Survival-only repositories use the commit this many months before the tip as the reference. */
export const EXTRA_REFERENCE_MONTHS = 3;

export interface RunFailure extends FetchFailure {
	repo: string;
	step: string;
}

/** A window whose old pin is the same commit as an earlier window's: run once, listed here. */
export interface DedupedWindow {
	repo: string;
	scope: string;
	window: string;
	sameAs: string;
}

export interface RepoResult {
	runs: RepoRun[];
	failures: RunFailure[];
	deduped: DedupedWindow[];
}

export interface RunOptions {
	seed: string;
	cloneRoot: string;
	treeRoot: string;
	windows: readonly WindowSpec[];
	history: boolean;
	/** Pinned latest commit per repository id; a repository without an entry uses the clone's tip. */
	tips?: Readonly<Record<string, string>>;
	/** The git runner (tests inject one); the default is the hardened runner. */
	git?: GitRunner;
}

const failure = (repo: string, step: string, f: FetchFailure): RunFailure => ({
	repo,
	step,
	...f,
});

interface Cloned {
	root: string;
	tip: string;
	tipDate: string;
}

interface WindowJob {
	spec: RepoSpec;
	scope: string;
	window: WindowSpec;
	cloned: Cloned;
	reference: { sha: string; date: string };
	latestTree: Map<string, string>;
	latestScan: TriageScan;
	options: RunOptions;
	/** Old pins already used for this scope, by commit, with the window that used each. */
	seen: Map<string, string>;
}

/** One window of one scope: find the old pin, export it, triage it, classify at the tip. */
async function runWindow(job: WindowJob): Promise<RepoRun | RunFailure | DedupedWindow> {
	const { spec, scope, window, cloned, reference, options } = job;
	const git = options.git ?? hardenedGit;
	const old =
		window.months === 0
			? { ok: true as const, ...reference }
			: await commitAtOrBefore(
					cloned.root,
					cloned.tip,
					monthsBefore(reference.date, window.months),
					git,
				);
	if (!old.ok) return failure(spec.id, `${window.label} commit`, old.failure);
	const sameAs = job.seen.get(old.sha);
	if (sameAs !== undefined) return { repo: spec.id, scope, window: window.label, sameAs };
	job.seen.set(old.sha, window.label);
	const dir = await exportScope(
		cloned.root,
		old.sha,
		scope,
		join(options.treeRoot, spec.id, window.label),
		git,
	);
	if (!dir.ok) return failure(spec.id, `${window.label} export`, dir.failure);
	const base = spec.scopes.length > 1 ? `${spec.id}~${scope}` : spec.id;
	const deepen: DeepenFn = async () => ({
		ok: true,
		root: cloned.root,
		reason: null,
		tip: cloned.tip,
	});
	return evaluateRepo(
		{
			id: `${base}@${window.label}`,
			meta: {
				repo: spec.id,
				window: window.label,
				cohort: spec.cohort,
				latestDate: cloned.tipDate,
			},
			scope,
			remote: spec.remote,
			pin: old.sha,
			pinDate: old.date,
			latestSha: cloned.tip,
			pinTree: await readPyTree(dir.dir),
			latestTree: job.latestTree,
			latestScan: job.latestScan,
			scan: await triageRecordsIn(dir.dir),
		},
		{ seed: options.seed, deepen: options.history ? deepen : null, workDir: options.cloneRoot },
	);
}

interface Opened {
	spec: RepoSpec;
	cloned: Cloned;
	reference: { sha: string; date: string };
}

/** Validate the entry, clone (or refresh) it and resolve the reference commit. */
async function open(input: RepoSpec, options: RunOptions): Promise<Opened | RunFailure> {
	const valid = repoSpecSchema.safeParse(input);
	if (!valid.success)
		return failure(String(input.id).slice(0, 40), "input", {
			class: "invalid-input",
			message: "repository entry failed validation",
		});
	const spec = valid.data;
	const git = options.git ?? hardenedGit;
	const cloned = await cloneBlobless(spec.remote, options.cloneRoot, spec.id, git);
	if (!cloned.ok) return failure(spec.id, "clone", cloned.failure);
	const pinned = options.tips?.[spec.id];
	if (pinned !== undefined) {
		const tip = await commitInfo(cloned.root, pinned, git);
		if (!tip.ok) return failure(spec.id, "pinned tip", tip.failure);
		cloned.tip = tip.sha;
		cloned.tipDate = tip.date;
	}
	const reference =
		spec.pin === null
			? await commitAtOrBefore(
					cloned.root,
					cloned.tip,
					monthsBefore(cloned.tipDate, EXTRA_REFERENCE_MONTHS),
					git,
				)
			: await commitInfo(cloned.root, spec.pin, git);
	if (!reference.ok) return failure(spec.id, "reference", reference.failure);
	if (pinned !== undefined) {
		const ancestry = await git(cloned.root, [
			"merge-base",
			"--is-ancestor",
			reference.sha,
			cloned.tip,
		]);
		if (!ancestry.ok)
			return failure(spec.id, "pinned tip", {
				class: "no-such-commit",
				message: `pinned tip ${cloned.tip.slice(0, 10)} does not descend from the pin ${reference.sha.slice(0, 10)}`,
			});
	}
	return { spec, cloned, reference };
}

/** Every window of one scope: export the tip once, then run each window not already seen. */
async function runScope(opened: Opened, scope: string, options: RunOptions): Promise<RepoResult> {
	const { spec, cloned, reference } = opened;
	const result: RepoResult = { runs: [], failures: [], deduped: [] };
	const tipDir = await exportScope(
		cloned.root,
		cloned.tip,
		scope,
		join(options.treeRoot, spec.id, "tip"),
		options.git ?? hardenedGit,
	);
	if (!tipDir.ok) {
		result.failures.push(failure(spec.id, `tip ${scope}`, tipDir.failure));
		return result;
	}
	const latestTree = await readPyTree(tipDir.dir);
	const latestScan = await triageRecordsIn(tipDir.dir);
	const seen = new Map<string, string>();
	for (const window of options.windows) {
		const done = await runWindow({
			spec,
			scope,
			window,
			cloned,
			reference,
			latestTree,
			latestScan,
			options,
			seen,
		});
		if ("class" in done) result.failures.push(done);
		else if ("sameAs" in done) result.deduped.push(done);
		else result.runs.push(done);
	}
	return result;
}

export async function runRepoWindows(input: RepoSpec, options: RunOptions): Promise<RepoResult> {
	const opened = await open(input, options);
	if ("class" in opened) return { runs: [], failures: [opened], deduped: [] };
	const result: RepoResult = { runs: [], failures: [], deduped: [] };
	for (const scope of opened.spec.scopes) {
		const part = await runScope(opened, scope, options);
		result.runs.push(...part.runs);
		result.failures.push(...part.failures);
		result.deduped.push(...part.deduped);
	}
	return result;
}
