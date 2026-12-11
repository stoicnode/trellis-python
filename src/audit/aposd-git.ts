/**
 * Opt-in Git history reader for the APOSD review. The only place the audit
 * touches Git, and only when `aposd.history.enabled`: it shells out to the
 * installed `git` read-only (`git log`, `git rev-parse`), never runs target
 * code, and reports an explicit state instead of failing the audit.
 */
import type { EffectiveAposdConfig } from "../contract/index.ts";

export interface HistoryCommit {
	sha: string;
	/** Repo-relative paths (relative to the audited root) the commit touched, after renames. */
	files: string[];
}

export interface AposdHistory {
	state: "available" | "incomplete" | "unavailable";
	reason?: string;
	head: string | null;
	/** Non-merge, non-bot commits in the window, newest first. */
	commits: HistoryCommit[];
	windowDays: number;
}

async function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
	const proc = Bun.spawn(["git", "-C", root, ...args], {
		stdout: "pipe",
		stderr: "ignore",
		env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
	});
	const out = await new Response(proc.stdout).text();
	return { ok: (await proc.exited) === 0, out };
}

/** `git log --name-status` records separated by NUL-framed headers; the new path wins on renames. */
export function parseLog(output: string, bots: ReadonlySet<string>): HistoryCommit[] {
	const commits: HistoryCommit[] = [];
	for (const block of output.split("\u0001").slice(1)) {
		const [header = "", ...rest] = block.split("\n");
		const [sha = "", author = ""] = header.split("\u0000");
		if (sha === "" || bots.has(author)) continue;
		const files = rest
			.filter((line) => line.trim() !== "")
			.map((line) => line.split("\t").at(-1) ?? "")
			.filter((path) => path !== "");
		commits.push({ sha, files: [...new Set(files)].sort() });
	}
	return commits;
}

export async function readAposdHistory(
	root: string,
	config: EffectiveAposdConfig["history"],
): Promise<AposdHistory> {
	const base = { head: null, commits: [], windowDays: config.windowDays };
	const head = await git(root, ["rev-parse", "HEAD"]);
	if (!head.ok)
		return { ...base, state: "unavailable", reason: "not a Git repository or no commits" };
	const sha = head.out.trim();
	const stamp = await git(root, ["log", "-1", "--format=%ct", "HEAD"]);
	const headTime = Number.parseInt(stamp.out.trim(), 10);
	const since = Number.isFinite(headTime) ? headTime - config.windowDays * 86_400 : 0;
	const log = await git(root, [
		"log",
		"--no-merges",
		"-M",
		"--relative",
		"--name-status",
		`--since=${since}`,
		"--format=%x01%H%x00%an",
		"--",
		".",
	]);
	if (!log.ok) return { ...base, head: sha, state: "unavailable", reason: "git log failed" };
	const shallow = await git(root, ["rev-parse", "--is-shallow-repository"]);
	const commits = parseLog(log.out, new Set(config.botAuthors));
	return shallow.out.trim() === "true"
		? {
				head: sha,
				commits,
				windowDays: config.windowDays,
				state: "incomplete",
				reason: "shallow clone: older history is missing",
			}
		: { head: sha, commits, windowDays: config.windowDays, state: "available" };
}
