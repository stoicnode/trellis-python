/** Read-only `git diff` / `git log` readers for the review surface. */
import type { ChangedFile } from "./gate.ts";
import type { CommitDiff } from "./ledger.ts";

async function git(root: string, args: string[]): Promise<string> {
	// Repository-configured programs (signature checks, fsmonitor, diff drivers) never run.
	const safe = [
		"-c",
		"log.showSignature=false",
		"-c",
		"core.fsmonitor=false",
		"-c",
		"core.quotepath=off",
	];
	const proc = Bun.spawn(["git", "-C", root, ...safe, ...args], {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
	});
	const [out, err] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	if ((await proc.exited) !== 0)
		throw new Error(`git ${args[0]} failed: ${err.trim() || "no output"}`);
	return out;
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
	return patch
		.split(/^diff --git /m)
		.slice(1)
		.flatMap((block) => parseBlock(block) ?? []);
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
		"--relative",
		"--format=%x01%H",
	]);
	return out
		.split("\u0001")
		.slice(1)
		.map((block) => {
			const [sha = "", ...rest] = block.split("\n");
			return { sha: sha.trim(), files: parsePatch(rest.join("\n")) };
		});
}
