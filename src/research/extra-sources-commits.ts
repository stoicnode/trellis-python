/**
 * Keyword-mined simplifying commits in the pinned repositories (research only). A commit whose
 * subject or body names a simplification or an exception clean-up, and whose diff touches a
 * class or a try/except in a scoped Python file, yields the parent version (candidate positive)
 * and the child version (paired negative). Only commit hashes and paths are committed; the code
 * is read at run time. The held-out repositories are excluded.
 */
import { runGit } from "../audit/safe-git.ts";
import { type ExtraItem, extraId, HELD_OUT_REPOSITORIES } from "./extra-sources.ts";
import { ACT_REF_PATTERN } from "./survival-text.ts";

const MAX_TEXT = 16_000;
const EXCEPTION_PATTERN =
	/(remove|drop) (redundant )?(try|except)|define .* out of existence|stop raising/i;

export const isMinedSubject = (message: string): boolean =>
	ACT_REF_PATTERN.test(message) || EXCEPTION_PATTERN.test(message);

export interface MinedCommit {
	sha: string;
	parent: string;
	subject: string;
}

/** Commits in `pin..tip` with exactly one parent whose message matches the mining pattern. */
export async function minedCommits(root: string, pin: string, tip: string): Promise<MinedCommit[]> {
	const result = await runGit(root, [
		"log",
		"--no-textconv",
		"--format=%H%x1f%P%x1f%s%x1f%b%x1e",
		`${pin}..${tip}`,
	]);
	if (!result.ok) return [];
	const commits: MinedCommit[] = [];
	for (const record of result.out.split("\x1e")) {
		const [sha = "", parents = "", subject = "", body = ""] = record.trim().split("\x1f");
		const parent = parents.split(" ")[0] ?? "";
		if (
			sha !== "" &&
			parent !== "" &&
			!parents.includes(" ") &&
			isMinedSubject(`${subject}\n${body}`)
		)
			commits.push({ sha, parent, subject });
	}
	return commits;
}

const TEST_PATH = /(^|\/)(tests?|testing)\/|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/;

export interface MinedUnit {
	path: string;
	/** Class name, or "module" for an exception edit. */
	owner: string;
}

const CLASS_HUNK = /^@@ [^@]+ @@ class (\w+)/;
const EXCEPTION_LINE = /^[+-]\s*(try:|except\b|finally:)/;

/** Units a commit's diff touches, found from hunk headers and try/except lines. */
export function unitsInDiff(diff: string): MinedUnit[] {
	const units = new Map<string, MinedUnit>();
	let path = "";
	for (const line of diff.split("\n")) {
		if (line.startsWith("+++ b/")) path = line.slice("+++ b/".length);
		else if (path.endsWith(".py")) {
			const cls = line.match(CLASS_HUNK)?.[1];
			if (cls !== undefined) units.set(`${path}\0${cls}`, { path, owner: cls });
			if (EXCEPTION_LINE.test(line)) units.set(`${path}\0module`, { path, owner: "module" });
		}
	}
	return [...units.values()];
}

async function showAt(root: string, rev: string, path: string): Promise<string | null> {
	const result = await runGit(root, ["show", `${rev}:${path}`]);
	return result.ok ? result.out : null;
}

function classText(text: string, owner: string): string {
	if (owner === "module") return text.slice(0, MAX_TEXT);
	const lines = text.split("\n");
	const start = lines.findIndex((l) => new RegExp(`^class\\s+${owner}\\b`).test(l));
	if (start < 0) return text;
	let end = start + 1;
	while (end < lines.length && (lines[end] === "" || /^\s/.test(lines[end] ?? ""))) end++;
	return lines.slice(start, end).join("\n").slice(0, MAX_TEXT);
}

async function commitPairs(
	repository: string,
	root: string,
	commit: MinedCommit,
	scope: string,
): Promise<ExtraItem[]> {
	const diff = await runGit(root, [
		"diff",
		"--no-ext-diff",
		"--no-textconv",
		"-U0",
		commit.parent,
		commit.sha,
		"--",
		scope,
	]);
	const items: ExtraItem[] = [];
	for (const unit of diff.ok ? unitsInDiff(diff.out) : []) {
		if (TEST_PATH.test(unit.path)) continue;
		const before = await showAt(root, commit.parent, unit.path);
		const after = await showAt(root, commit.sha, unit.path);
		if (before === null || after === null) continue;
		const kind = unit.owner === "module" ? "exception-density" : "shallow-module";
		const pairId = extraId("commits", repository, commit.sha, unit.path, unit.owner);
		const meta = { repository, commit: commit.sha, path: unit.path, owner: unit.owner };
		const base = { source: "extra:commits", kind, pairId, hint: commit.subject, meta } as const;
		items.push(
			{
				...base,
				id: `${pairId}-b`,
				role: "candidate-positive",
				text: classText(before, unit.owner),
			},
			{ ...base, id: `${pairId}-a`, role: "paired-negative", text: classText(after, unit.owner) },
		);
	}
	return items;
}

/** Items for one repository's mined commits; scope-limited and capped. */
export async function mineRepository(
	repository: string,
	root: string,
	range: { pin: string; tip: string; scope: string },
	cap: number,
): Promise<ExtraItem[]> {
	if ((HELD_OUT_REPOSITORIES as readonly string[]).includes(repository)) return [];
	const items: ExtraItem[] = [];
	for (const commit of await minedCommits(root, range.pin, range.tip)) {
		if (items.length >= cap) break;
		items.push(...(await commitPairs(repository, root, commit, range.scope)));
	}
	return items.slice(0, cap);
}
