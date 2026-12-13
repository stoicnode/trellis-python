/**
 * Fetching for the multi-window survival test (research only). One blobless clone per repository
 * holds the whole commit graph; each window's old tree and the latest tree are exported from it
 * with `git archive`, so no checkout touches the clone and no target configuration runs.
 * Everything that reaches git is validated first (id, https GitHub URL, commit hex, scope) and
 * every call goes through one hardened runner: no prompts, https only, no hooks, a timeout, and
 * `--`/`--end-of-options` before user-derived arguments.
 */

import { lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { SAFE_GIT_CONFIG } from "../audit/safe-git.ts";

export type FailureClass =
	| "host-blocked"
	| "not-found"
	| "timeout"
	| "network"
	| "no-such-commit"
	| "scope-missing"
	| "invalid-input"
	| "git-error";

export interface FetchFailure {
	class: FailureClass;
	message: string;
}

/** Validated survival inputs: nothing else may reach a git argument or a filesystem path. */
export const repoIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/);
export const remoteSchema = z
	.string()
	.regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/);
export const commitSchema = z.string().regex(/^[0-9a-f]{7,40}$/);
export const scopeSchema = z
	.string()
	.regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/)
	.refine((scope) => !scope.split("/").includes(".."));

/**
 * Name the failure so a report says why a repository is missing, never just that it is. Status
 * codes count only in the places git prints them (`returned error: 403`, `response 407`), so a
 * SHA or a path containing the digits is never read as a status.
 */
export function classifyGitError(err: string): FailureClass {
	if (
		/(?:returned error|response|status|http\/[\d.]+)[: ]+(?:403|407)\b|forbidden|proxy authentication|tunnel failed|access denied|blocked by/i.test(
			err,
		)
	)
		return "host-blocked";
	if (
		/(?:returned error|response|status)[: ]+404\b|repository (?:.* )?not found|does not exist/i.test(
			err,
		)
	)
		return "not-found";
	if (/timed out|timeout/i.test(err)) return "timeout";
	if (/could not resolve|connection|unable to access|early eof|rpc failed|reset/i.test(err))
		return "network";
	return "git-error";
}

const lastLine = (err: string): string => err.trim().split("\n").pop() ?? "";

export type Fetched<T> = ({ ok: true } & T) | { ok: false; failure: FetchFailure };

const fail = (cls: FailureClass, message: string): { ok: false; failure: FetchFailure } => ({
	ok: false,
	failure: { class: cls, message },
});

export interface GitRun {
	ok: boolean;
	out: string;
	err: string;
}

/** Runs git with `args` in `cwd` (the test seam; the default is {@link hardenedGit}). */
export type GitRunner = (
	cwd: string,
	args: readonly string[],
	timeoutMs?: number,
) => Promise<GitRun>;

export const CLONE_TIMEOUT_MS = 600_000;
export const GIT_TIMEOUT_MS = 120_000;
export const ARCHIVE_TIMEOUT_MS = 300_000;

/** Config on every call: the read-only pins of the shared runner, no hooks, https only. */
export const HARDENED_GIT_CONFIG = [
	...SAFE_GIT_CONFIG,
	"-c",
	"core.hooksPath=/dev/null",
	"-c",
	"protocol.allow=never",
	"-c",
	"protocol.https.allow=always",
] as const;

export const HARDENED_GIT_ENV = {
	GIT_TERMINAL_PROMPT: "0",
	GIT_ALLOW_PROTOCOL: "https",
	GIT_ASKPASS: "true",
	GIT_OPTIONAL_LOCKS: "0",
	LC_ALL: "C",
} as const;

export const hardenedGit: GitRunner = async (cwd, args, timeoutMs = GIT_TIMEOUT_MS) => {
	let timedOut = false;
	try {
		const proc = Bun.spawn(["git", "-C", cwd, ...HARDENED_GIT_CONFIG, ...args], {
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, ...HARDENED_GIT_ENV },
		});
		const timer = setTimeout(() => {
			timedOut = true;
			proc.kill();
		}, timeoutMs);
		try {
			const [out, err] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			const code = await proc.exited;
			return {
				ok: code === 0 && !timedOut,
				out,
				err: timedOut ? `${err}\ngit timed out after ${timeoutMs} ms` : err,
			};
		} finally {
			clearTimeout(timer);
		}
	} catch (cause) {
		return { ok: false, out: "", err: cause instanceof Error ? cause.message : String(cause) };
	}
};

/**
 * A work directory: a fresh private temp directory when none is given; a given one must not exist
 * (it is created 0700) or be a real directory this user owns that no one else can write to.
 */
export function prepareWorkDir(given: string | undefined, label: string): string {
	if (given === undefined) return mkdtempSync(join(tmpdir(), `${label}-`));
	const dir = resolve(given);
	let info: ReturnType<typeof lstatSync> | null = null;
	try {
		info = lstatSync(dir);
	} catch {
		info = null;
	}
	if (info === null) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		return dir;
	}
	const owned = typeof process.getuid !== "function" || info.uid === process.getuid();
	if (!info.isDirectory() || !owned || (info.mode & 0o022) !== 0)
		throw new Error(`${given} must be a directory you own that others cannot write to`);
	return dir;
}

/** The tip of the default branch: the remote's HEAD ref, else the clone's own HEAD. */
async function resolveTip(git: GitRunner, root: string): Promise<string> {
	const remote = await git(root, ["rev-parse", "--verify", "refs/remotes/origin/HEAD"]);
	if (remote.ok) return remote.out.trim();
	return (await git(root, ["rev-parse", "--verify", "HEAD"])).out.trim();
}

/**
 * Blobless, checkout-free clone (full commit and tree history, blobs fetched on demand). An
 * existing clone is reused only when its origin is `remote`, and is fetched first so the tip is
 * current.
 */
export async function cloneBlobless(
	remote: string,
	parent: string,
	name: string,
	git: GitRunner = hardenedGit,
): Promise<Fetched<{ root: string; tip: string; tipDate: string }>> {
	if (!remoteSchema.safeParse(remote).success || !repoIdSchema.safeParse(name).success)
		return fail("invalid-input", "repository id or remote is not allowed");
	const root = join(parent, name);
	mkdirSync(parent, { recursive: true, mode: 0o700 });
	const existing = await git(root, ["rev-parse", "--git-dir"]);
	if (existing.ok) {
		const origin = (await git(root, ["config", "--get", "remote.origin.url"])).out.trim();
		if (origin !== remote) return fail("git-error", `existing clone ${name} has another origin`);
		const fetched = await git(
			root,
			["fetch", "--filter=blob:none", "--no-tags", "origin"],
			CLONE_TIMEOUT_MS,
		);
		if (!fetched.ok) return fail(classifyGitError(fetched.err), lastLine(fetched.err));
	} else {
		const clone = await git(
			parent,
			["clone", "--filter=blob:none", "--no-checkout", "--", remote, name],
			CLONE_TIMEOUT_MS,
		);
		if (!clone.ok) return fail(classifyGitError(clone.err), lastLine(clone.err));
	}
	const tip = await resolveTip(git, root);
	if (!commitSchema.safeParse(tip).success) return fail("no-such-commit", "clone has no tip");
	const date = (
		await git(root, ["show", "-s", "--format=%cI", "--end-of-options", tip])
	).out.trim();
	return { ok: true, root, tip, tipDate: date };
}

/** ISO date `months` before `iso` (calendar months, day clamped by the Date rollover). */
export function monthsBefore(iso: string, months: number): string {
	const d = new Date(iso);
	d.setUTCMonth(d.getUTCMonth() - months);
	return d.toISOString();
}

/** The newest commit reachable from `tip` whose commit date is at or before `iso`. */
export async function commitAtOrBefore(
	root: string,
	tip: string,
	iso: string,
	git: GitRunner = hardenedGit,
): Promise<Fetched<{ sha: string; date: string }>> {
	if (!commitSchema.safeParse(tip).success || Number.isNaN(Date.parse(iso)))
		return fail("invalid-input", "tip or date is not valid");
	const found = await git(root, [
		"rev-list",
		"-1",
		"--first-parent",
		`--before=${iso}`,
		"--end-of-options",
		tip,
	]);
	const sha = found.out.trim();
	if (!found.ok || sha === "") return fail("no-such-commit", `no commit at or before ${iso}`);
	const date = (
		await git(root, ["show", "-s", "--format=%cI", "--end-of-options", sha])
	).out.trim();
	return { ok: true, sha, date };
}

/** The named commit and its commit date, failing when the clone lacks it. */
export async function commitInfo(
	root: string,
	sha: string,
	git: GitRunner = hardenedGit,
): Promise<Fetched<{ sha: string; date: string }>> {
	if (!commitSchema.safeParse(sha).success) return fail("invalid-input", "commit is not hex");
	const shown = await git(root, ["show", "-s", "--format=%H %cI", "--end-of-options", sha]);
	const [full, date] = shown.out.trim().split(" ");
	if (!shown.ok || full === undefined || date === undefined)
		return fail("no-such-commit", `commit ${sha.slice(0, 10)} not in the clone`);
	return { ok: true, sha: full, date };
}

/** True when `target` is `parent` or inside it, by resolved path. */
export function isInside(parent: string, target: string): boolean {
	const rel = relative(resolve(parent), resolve(target));
	return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/**
 * Export `scope` of `sha` into `dest` (so the files land at `dest/<scope>`). `dest` is emptied
 * first, so nothing from an earlier export survives; the archive is written by the hardened
 * runner and unpacked with `tar`.
 */
export async function exportScope(
	root: string,
	sha: string,
	scope: string,
	dest: string,
	git: GitRunner = hardenedGit,
): Promise<Fetched<{ dir: string }>> {
	if (!commitSchema.safeParse(sha).success || !scopeSchema.safeParse(scope).success)
		return fail("invalid-input", "commit or scope is not allowed");
	const target = join(dest, scope);
	if (!isInside(dest, target)) return fail("invalid-input", "scope escapes the export directory");
	const listing = await git(root, ["ls-tree", "--name-only", sha, "--", scope]);
	if (!listing.ok || listing.out.trim() === "")
		return fail("scope-missing", `${scope} absent at ${sha.slice(0, 10)}`);
	rmSync(dest, { recursive: true, force: true });
	mkdirSync(dest, { recursive: true, mode: 0o700 });
	const scratch = mkdtempSync(join(tmpdir(), "survival-archive-"));
	try {
		const tarFile = join(scratch, "scope.tar");
		const packed = await git(
			root,
			["archive", "--format=tar", `--output=${tarFile}`, sha, "--", scope],
			ARCHIVE_TIMEOUT_MS,
		);
		if (!packed.ok) return fail(classifyGitError(packed.err), lastLine(packed.err));
		const untar = Bun.spawn(["tar", "-x", "--no-same-owner", "-C", dest, "-f", tarFile], {
			stderr: "pipe",
		});
		const [unpackErr, unpacked] = await Promise.all([
			new Response(untar.stderr).text(),
			untar.exited,
		]);
		if (unpacked !== 0) return fail("git-error", lastLine(unpackErr));
		return { ok: true, dir: target };
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
