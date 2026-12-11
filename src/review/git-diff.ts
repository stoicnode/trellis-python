/** Read-only `git diff` / `git log` readers for the review surface. */
import { runGit } from "../audit/safe-git.ts";
import type { ChangedFile } from "./gate.ts";
import type { CommitDiff } from "./ledger.ts";

async function git(root: string, args: string[]): Promise<string> {
	const result = await runGit(root, args);
	if (!result.ok) throw new Error(`git ${args[0]} failed: ${result.err.trim() || "no output"}`);
	return result.out;
}

function applyHeader(file: ChangedFile, line: string): void {
	if (line.startsWith("new file mode")) file.status = "A";
	else if (line.startsWith("deleted file mode")) file.status = "D";
	else if (line.startsWith("rename to ")) file.status = "R";
	else if (line.startsWith("similarity index "))
		file.similarity = Number.parseInt(line.slice("similarity index ".length), 10);
}

function parseBlock(block: string): ChangedFile | null {
	const lines = block.split("\n");
	const path = /^a\/(.+?) b\/(.+)$/.exec(lines[0] ?? "")?.[2] ?? "";
	if (path === "") return null;
	const file: ChangedFile = { path, status: "M", similarity: null, added: [], removed: [] };
	const firstHunk = lines.findIndex((line) => line.startsWith("@@"));
	for (const line of lines.slice(1, firstHunk === -1 ? undefined : firstHunk))
		applyHeader(file, line);
	if (firstHunk === -1) return file;
	for (const line of lines.slice(firstHunk)) {
		if (line.startsWith("+") && !line.startsWith("+++")) file.added.push(line.slice(1));
		else if (line.startsWith("-") && !line.startsWith("---")) file.removed.push(line.slice(1));
	}
	return file;
}

/** Parse a `git diff -M -U0` patch into per-file status and changed lines. */
export function parsePatch(patch: string): ChangedFile[] {
	const blocks = patch.split(/^diff --git /m).slice(1);
	const files = blocks.flatMap((block) => parseBlock(block) ?? []);
	if (files.length !== blocks.length)
		throw new Error("git diff output could not be parsed; refusing to treat the change as empty");
	return files;
}

/** Files changed between `base` and HEAD (merge-base diff) and every commit message in the range. */
export async function readChange(
	root: string,
	base: string,
): Promise<{ files: ChangedFile[]; messages: string }> {
	const [patch, messages] = await Promise.all([
		git(root, [
			"diff",
			"-M",
			"-U0",
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--relative",
			`${base}...HEAD`,
		]),
		git(root, ["log", "--format=%B", `${base}..HEAD`]),
	]);
	return { files: parsePatch(patch), messages };
}

/** The last `limit` non-merge commits on HEAD, newest first, each with its changed lines. */
export async function readRecentCommits(root: string, limit: number): Promise<CommitDiff[]> {
	const out = await git(root, [
		"log",
		"-n",
		String(limit),
		"--no-merges",
		"-M",
		"-U0",
		"--no-color",
		"--no-ext-diff",
		"--no-textconv",
		"--src-prefix=a/",
		"--dst-prefix=b/",
		"--relative",
		"--format=%x01%H%x02%B%x03",
	]);
	return out
		.split("\u0001")
		.slice(1)
		.map((block) => {
			const [sha = "", afterSha = ""] = block.split("\u0002", 2);
			const end = afterSha.indexOf("\u0003");
			return {
				sha: sha.trim(),
				message: afterSha.slice(0, end === -1 ? 0 : end),
				files: parsePatch(afterSha.slice(end + 1)),
			};
		});
}
