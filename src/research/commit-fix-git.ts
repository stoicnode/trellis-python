/**
 * The git side of the commit categoriser (research only): list candidate commits of a clone and
 * read one commit's touched Python files at the parent and the child. Every call goes through the
 * hardened read-only runner of src/audit/safe-git.ts; arguments derived from data come after
 * `--end-of-options` or `--`, and nothing here touches the network (a blobless clone fetches the
 * blobs a diff needs through git itself).
 */

import { runGit } from "../audit/safe-git.ts";
import type { CommitInput } from "./commit-fix-types.ts";

/** Commits touching more Python files than this are skipped (the scan cost grows with them). */
export const MAX_FILES = 12;
/** A file larger than this is not read (generated data, vendored code). */
export const MAX_FILE_BYTES = 300_000;

const TEST_PATH =
	/(?:^|\/)(?:tests?|testing|test_utils|conftest)(?:\/|\.py$)|(?:^|\/)test_[^/]*\.py$|_tests?\.py$/;

/** A production Python path: a `.py` file that is not under a test directory or named as a test. */
export const isProductionPython = (path: string): boolean =>
	path.endsWith(".py") && !TEST_PATH.test(path);

export interface Candidate {
	hash: string;
	subject: string;
	/** Production Python files the commit touches (post-image paths). */
	files: string[];
	/** Whether the commit also touches a test file (a test-only commit never reaches here). */
	touchesTests: boolean;
}

const underScopes = (path: string, scopes: readonly string[]): boolean =>
	scopes.length === 0 || scopes.some((s) => s === "." || path === s || path.startsWith(`${s}/`));

/**
 * Single-parent commits since `sinceIso` reachable from `tip` that touch production Python under
 * `scopes`. Test-only commits are excluded; commits above {@link MAX_FILES} files are too.
 */
export async function listCandidates(
	root: string,
	tip: string,
	sinceIso: string,
	scopes: readonly string[],
): Promise<Candidate[]> {
	const log = await runGit(root, [
		"log",
		"--no-merges",
		"--no-textconv",
		`--since=${sinceIso}`,
		"--format=%x1e%H%x1f%P%x1f%s",
		"--name-only",
		"--end-of-options",
		tip,
	]);
	if (!log.ok) return [];
	return log.out.split("\x1e").flatMap((record): Candidate[] => {
		const [header = "", ...rest] = record.trim().split("\n");
		const [hash = "", parents = "", subject = ""] = header.split("\x1f");
		if (!/^[0-9a-f]{40}$/.test(hash) || !/^[0-9a-f]{40}$/.test(parents)) return [];
		const py = rest.filter((p) => p.endsWith(".py") && underScopes(p, scopes));
		const files = py.filter(isProductionPython);
		if (files.length === 0 || files.length > MAX_FILES) return [];
		return [{ hash, subject, files, touchesTests: files.length < py.length }];
	});
}

interface Change {
	status: string;
	from: string;
	to: string;
}

function parseChanges(out: string): Change[] {
	return out.split("\n").flatMap((line): Change[] => {
		const [status = "", from = "", to = from] = line.split("\t");
		return status === "" ? [] : [{ status, from, to }];
	});
}

/** A blob's text, `null` when the path does not exist at the revision, `OVERSIZE` past the cap. */
const OVERSIZE = Symbol("oversize");

async function blob(root: string, rev: string, path: string): Promise<string | null | symbol> {
	const size = await runGit(root, ["cat-file", "-s", "--end-of-options", `${rev}:${path}`]);
	if (!size.ok) return null;
	if (Number(size.out.trim()) > MAX_FILE_BYTES) return OVERSIZE;
	const shown = await runGit(root, ["show", "--no-textconv", "--end-of-options", `${rev}:${path}`]);
	return shown.ok ? shown.out : null;
}

/** The reasons a commit is skipped, named as the report counts them. */
export const SKIP_MISSING = "commit not in the clone";
export const SKIP_TEST_ONLY = "touches only test files";
export const SKIP_NO_PYTHON = "touches no Python file";
export const SKIP_TOO_MANY = `touches more than ${MAX_FILES} production files`;

export type ReadResult = { ok: true; input: CommitInput } | { ok: false; reason: string };

/** The parent and child trees of the changes, or null when any touched file is over the size cap. */
async function trees(root: string, parents: string, full: string, changes: readonly Change[]) {
	const parent = new Map<string, string>();
	const child = new Map<string, string>();
	const renames = new Map<string, string>();
	for (const c of changes) {
		if (c.status.startsWith("R")) renames.set(c.from, c.to);
		const before = c.status.startsWith("A") ? null : await blob(root, parents, c.from);
		const after = c.status.startsWith("D") ? null : await blob(root, full, c.to);
		if (before === OVERSIZE || after === OVERSIZE) return null;
		if (typeof before === "string") parent.set(c.from, before);
		if (typeof after === "string") child.set(c.to, after);
	}
	return { parent, child, renames };
}

/** Read one commit: its subject and the touched production `.py` files at both versions. */
export async function readCommit(
	root: string,
	repository: string,
	hash: string,
	scopes: readonly string[] = [],
): Promise<ReadResult> {
	const format = "--format=%H%x1f%P%x1f%s";
	const head = await runGit(root, ["show", "-s", format, "--end-of-options", hash]);
	const [full = "", parents = "", subject = ""] = head.out.trim().split("\x1f");
	if (!head.ok || !/^[0-9a-f]{40}$/.test(full)) return { ok: false, reason: SKIP_MISSING };
	if (!/^[0-9a-f]{40}$/.test(parents)) return { ok: false, reason: "not a single-parent commit" };
	const flags = ["--name-status", "--no-ext-diff", "--no-textconv", "-l5000"];
	const diff = await runGit(root, ["diff", "-M", ...flags, parents, full]);
	if (!diff.ok) return { ok: false, reason: "git diff failed" };
	const python = parseChanges(diff.out).filter((c) => c.to.endsWith(".py"));
	const changes = python.filter((c) => isProductionPython(c.to) && underScopes(c.to, scopes));
	if (changes.length === 0)
		return { ok: false, reason: python.length > 0 ? SKIP_TEST_ONLY : SKIP_NO_PYTHON };
	if (changes.length > MAX_FILES) return { ok: false, reason: SKIP_TOO_MANY };
	const read = await trees(root, parents, full, changes);
	if (read === null) return { ok: false, reason: `a touched file is over ${MAX_FILE_BYTES} bytes` };
	return { ok: true, input: { repository, hash: full, subject, ...read } };
}
