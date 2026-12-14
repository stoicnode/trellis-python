/**
 * The old-pin and tip trees the history contrasts need (research only, read-only). Every pin and
 * tip is read from `contrasts.json` (`meta.pin`, `meta.tip`), never re-derived, so a fresh machine
 * rebuilds exactly the trees the jury saw. Trees are exported from a blobless clone with the
 * survival fetcher (github.com over https only; no target command runs).
 */
import { join } from "node:path";
import { z } from "zod";
import { type Contrast, contrastSchema } from "./contrast-types.ts";
import {
	cloneBlobless,
	commitInfo,
	commitSchema,
	exportScope,
	type Fetched,
	type FetchFailure,
	type GitRunner,
	hardenedGit,
	remoteSchema,
} from "./survival-fetch.ts";

/** One tree to export: `sha` of `repo`, scope `scope`, landing at `<treeRoot>/<dest>/<scope>`. */
export interface TreeJob {
	repo: string;
	sha: string;
	scope: string;
	dest: string;
}

export interface TreeFailure extends FetchFailure {
	repo: string;
	step: string;
}

export interface TreePlan {
	jobs: TreeJob[];
	/** Contrast pair ids the plan could not resolve to a pin, tip or scope. */
	unresolved: string[];
}

export const remotesSchema = z.object({
	repositories: z.array(
		z.object({
			id: z.string(),
			remote: z.string().optional(),
			url: z.string().optional(),
			scopes: z.array(z.object({ path: z.string() })),
		}),
	),
});

export interface RepoInfo {
	remote: string;
	scopes: string[];
}

/** Repository id to remote and scope paths, from manifests (later manifests add, never replace). */
export function repoInfos(manifests: readonly unknown[]): Map<string, RepoInfo> {
	const infos = new Map<string, RepoInfo>();
	for (const manifest of manifests)
		for (const entry of remotesSchema.parse(manifest).repositories)
			if (!infos.has(entry.id))
				infos.set(entry.id, {
					remote: entry.remote ?? entry.url ?? "",
					scopes: entry.scopes.map((s) => s.path),
				});
	return infos;
}

/** `<repo>/<window>/<scope>` to the export destination `<repo>/<window>` and its scope. */
function split(dir: string, scopes: readonly string[]): { dest: string; scope: string } | null {
	for (const scope of scopes)
		if (dir.endsWith(`/${scope}`)) return { dest: dir.slice(0, -scope.length - 1), scope };
	return null;
}

/** The distinct old-pin and tip exports the history contrasts need, one job per directory. */
export function planTrees(contrasts: readonly Contrast[], infos: Map<string, RepoInfo>): TreePlan {
	const jobs = new Map<string, TreeJob>();
	const unresolved: string[] = [];
	for (const contrast of contrasts) {
		if (contrast.source !== "history") continue;
		const scopes = infos.get(contrast.violation.repo)?.scopes ?? [];
		const sides = [
			{ side: contrast.violation, sha: contrast.meta.pin },
			{ side: contrast.clean, sha: contrast.meta.tip },
		];
		const planned: TreeJob[] = [];
		for (const { side, sha } of sides) {
			const found = split(side.dir, scopes);
			if (found === null || sha === undefined || !commitSchema.safeParse(sha).success) break;
			planned.push({ repo: side.repo, sha, ...found });
		}
		if (planned.length !== sides.length) unresolved.push(contrast.pairId);
		for (const job of planned) jobs.set(`${job.dest}\0${job.scope}`, job);
	}
	return { jobs: [...jobs.values()], unresolved };
}

export interface BuildResult {
	exported: string[];
	failures: TreeFailure[];
}

interface Roots {
	cloneRoot: string;
	treeRoot: string;
}

/** The blobless clone of the job's repository (made once per run), or the failure that blocked it. */
async function cloneOf(
	job: TreeJob,
	infos: Map<string, RepoInfo>,
	roots: Roots,
	clones: Map<string, Fetched<{ root: string }>>,
	git: GitRunner,
): Promise<Fetched<{ root: string }>> {
	const known = clones.get(job.repo);
	if (known !== undefined) return known;
	const remote = infos.get(job.repo)?.remote ?? "";
	const cloned: Fetched<{ root: string }> = remoteSchema.safeParse(remote).success
		? await cloneBlobless(remote, roots.cloneRoot, job.repo, git)
		: { ok: false, failure: { class: "invalid-input", message: "no allowed github remote" } };
	clones.set(job.repo, cloned);
	return cloned;
}

/** Clone each repository once and export every planned tree at its exact recorded commit. */
export async function buildTrees(
	jobs: readonly TreeJob[],
	infos: Map<string, RepoInfo>,
	roots: Roots,
	git: GitRunner = hardenedGit,
): Promise<BuildResult> {
	const result: BuildResult = { exported: [], failures: [] };
	const clones = new Map<string, Fetched<{ root: string }>>();
	for (const job of jobs) {
		const fail = (step: string, f: FetchFailure) =>
			result.failures.push({ repo: job.repo, step, ...f });
		const cloned = await cloneOf(job, infos, roots, clones, git);
		if (!cloned.ok) {
			// Report a repository's clone failure once, not once per tree.
			if (!result.failures.some((f) => f.repo === job.repo && f.step === "clone"))
				fail("clone", cloned.failure);
			continue;
		}
		const known = await commitInfo(cloned.root, job.sha, git);
		if (!known.ok) {
			fail(`commit ${job.sha.slice(0, 10)}`, known.failure);
			continue;
		}
		const dest = join(roots.treeRoot, job.dest);
		const exported = await exportScope(cloned.root, known.sha, job.scope, dest, git);
		if (exported.ok) result.exported.push(`${job.dest}/${job.scope}@${known.sha.slice(0, 10)}`);
		else fail(`export ${job.dest}`, exported.failure);
	}
	return result;
}

export function parseContrasts(text: string): Contrast[] {
	return z.array(contrastSchema).parse(JSON.parse(text));
}
