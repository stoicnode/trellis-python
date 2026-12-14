/**
 * Orchestration of the commit categoriser run (research only): read the survival repositories,
 * clone each blobless (the only network use, through the hardened git of the survival test), draw
 * the three arms, read the optional ActRef-style file, categorise every commit and collect the
 * records the report renders. Clones and the categoriser run one commit at a time per repository;
 * repositories run a few at a time.
 */

import { z } from "zod";
import { categoriseCommit } from "./commit-fix.ts";
import type { ActRefEntry } from "./commit-fix-actref.ts";
import { readCommit } from "./commit-fix-git.ts";
import type { CommitRecord, RepoDraw, ReportMeta } from "./commit-fix-report.ts";
import { sampleRepository } from "./commit-fix-sample.ts";
import {
	cloneBlobless,
	commitInfo,
	commitSchema,
	monthsBefore,
	remoteSchema,
	repoIdSchema,
	scopeSchema,
} from "./survival-fetch.ts";

export const repoEntrySchema = z.object({
	id: repoIdSchema,
	remote: remoteSchema.optional(),
	url: remoteSchema.optional(),
	scopes: z.array(z.object({ path: scopeSchema })).min(1),
});
export const manifestSchema = z.object({ repositories: z.array(repoEntrySchema) });

export interface RepoSpec {
	id: string;
	remote: string;
	scopes: string[];
}

/** Repositories of a survival manifest (`remote` or `url`, with scope paths). */
export function reposOfManifest(json: unknown): RepoSpec[] {
	return manifestSchema.parse(json).repositories.flatMap((e) => {
		const remote = e.remote ?? e.url;
		return remote === undefined ? [] : [{ id: e.id, remote, scopes: e.scopes.map((s) => s.path) }];
	});
}

export type OpenFn = (
	spec: { id: string; remote: string },
	parent: string,
) => Promise<
	{ ok: true; root: string; tip: string; tipDate: string } | { ok: false; message: string }
>;

export const openClone: OpenFn = async (spec, parent) => {
	const cloned = await cloneBlobless(spec.remote, parent, spec.id);
	return cloned.ok
		? cloned
		: { ok: false, message: `${cloned.failure.class}: ${cloned.failure.message}` };
};

export interface RunOptions {
	seed: string;
	windowMonths: number;
	/** Keyword commits wanted over all repositories; the control and structural arms draw as many. */
	sample: number;
	maxExamine: number;
	cloneRoot: string;
	repos: readonly RepoSpec[];
	tips?: Readonly<Record<string, string>>;
	actref?: readonly ActRefEntry[];
	/** Read only the ActRef entries: the survival repositories are not cloned or mined. */
	actrefOnly?: boolean;
	open?: OpenFn;
	concurrency?: number;
	log?: (line: string) => void;
}

export interface RunResult {
	records: CommitRecord[];
	meta: Pick<ReportMeta, "repos" | "failures" | "quota" | "tipsPinned" | "skips" | "actrefOnly">;
}

type Outcome = {
	records: CommitRecord[];
	draw: RepoDraw | null;
	failure: string | null;
	/** Reason to number of ActRef commits skipped for it. */
	skips?: Map<string, number>;
};

export const SKIP_UNOPENED = "repository could not be cloned";

/** The tip of a repository: the pinned commit when the tips file names one, else the clone's. */
async function tipOf(
	opened: { root: string; tip: string; tipDate: string },
	pinned: string | undefined,
) {
	if (pinned === undefined || !commitSchema.safeParse(pinned).success) return opened;
	const info = await commitInfo(opened.root, pinned);
	return info.ok ? { root: opened.root, tip: info.sha, tipDate: info.date } : opened;
}

async function mine(spec: RepoSpec, quota: number, options: RunOptions): Promise<Outcome> {
	const opened = await (options.open ?? openClone)(spec, options.cloneRoot);
	if (!opened.ok) return { records: [], draw: null, failure: opened.message };
	const { root, tip, tipDate } = await tipOf(opened, options.tips?.[spec.id]);
	const sampled = await sampleRepository({
		repository: spec.id,
		root,
		tip,
		sinceIso: monthsBefore(tipDate, options.windowMonths),
		scopes: spec.scopes,
		seed: options.seed,
		quota,
		maxExamine: options.maxExamine,
	});
	const records: CommitRecord[] = [];
	for (const d of sampled.drawn)
		records.push({
			source: d.arm,
			fix: await categoriseCommit(d.input),
			keyword: d.keyword,
			structure: d.structure,
			given: [],
		});
	const count = (arm: string) => records.filter((r) => r.source === arm).length;
	const draw = {
		repository: spec.id,
		eligible: sampled.eligible,
		examined: sampled.examined,
		keyword: count("keyword"),
		control: count("control"),
		structural: count("structural"),
		fallbacks: sampled.drawn.filter((d) => d.fallback).length,
		unmatched: sampled.unmatched,
	};
	options.log?.(
		`${spec.id}: ${draw.keyword} keyword, ${draw.control} control, ${draw.structural} structural of ${draw.eligible} eligible`,
	);
	return { records, draw, failure: null };
}

/** The ActRef-style entries of one repository, categorised against its clone. */
async function actrefRecords(
	id: string,
	remote: string,
	entries: readonly ActRefEntry[],
	options: RunOptions,
): Promise<Outcome> {
	const opened = await (options.open ?? openClone)({ id, remote }, options.cloneRoot);
	if (!opened.ok)
		return {
			records: [],
			draw: null,
			failure: opened.message,
			skips: new Map([[SKIP_UNOPENED, entries.length]]),
		};
	const records: CommitRecord[] = [];
	const skips = new Map<string, number>();
	for (const entry of entries) {
		const read = await readCommit(opened.root, id, entry.hash);
		if (!read.ok) {
			skips.set(read.reason, (skips.get(read.reason) ?? 0) + 1);
			continue;
		}
		records.push({
			source: "actref",
			fix: await categoriseCommit(read.input),
			keyword: false,
			structure: [],
			given: entry.labels,
		});
	}
	return { records, draw: null, failure: null, skips };
}

/** Run `jobs` with at most `width` in flight, keeping the input order of the results. */
async function pool<T>(jobs: ReadonlyArray<() => Promise<T>>, width: number): Promise<T[]> {
	const results: T[] = new Array(jobs.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		for (let at = next++; at < jobs.length; at = next++)
			results[at] = await (jobs[at] as () => Promise<T>)();
	};
	await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
	return results;
}

const bySkip = (a: { reason: string; count: number }, b: { reason: string; count: number }) =>
	b.count - a.count || a.reason.localeCompare(b.reason);

/** Draw, categorise and collect everything the report needs. */
export async function runCommitFix(options: RunOptions): Promise<RunResult> {
	const repos = options.actrefOnly === true ? [] : options.repos;
	const quota = Math.max(1, Math.ceil(options.sample / Math.max(1, repos.length)));
	const width = options.concurrency ?? 3;
	const mined = await pool(
		repos.map((spec) => () => mine(spec, quota, options)),
		width,
	);
	const byRepo = new Map<string, { remote: string; entries: ActRefEntry[] }>();
	for (const entry of options.actref ?? []) {
		const slot = byRepo.get(entry.id) ?? { remote: entry.remote, entries: [] };
		slot.entries.push(entry);
		byRepo.set(entry.id, slot);
	}
	const given = await pool(
		[...byRepo].map(
			([id, { remote, entries }]) =>
				() =>
					actrefRecords(id, remote, entries, options),
		),
		width,
	);
	const all = [...mined, ...given];
	const failures = all.flatMap((o, i) =>
		o.failure === null
			? []
			: [
					{
						repository: repos[i]?.id ?? [...byRepo.keys()][i - mined.length] ?? "?",
						message: o.failure,
					},
				],
	);
	const skips = new Map<string, number>();
	for (const o of all)
		for (const [reason, n] of o.skips ?? []) skips.set(reason, (skips.get(reason) ?? 0) + n);
	return {
		records: all.flatMap((o) => o.records),
		meta: {
			skips: [...skips].map(([reason, count]) => ({ reason, count })).sort(bySkip),
			actrefOnly: options.actrefOnly === true,
			repos: mined.flatMap((o) => (o.draw === null ? [] : [o.draw])),
			failures,
			quota,
			tipsPinned: options.tips !== undefined,
		},
	};
}
