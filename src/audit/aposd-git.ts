/**
 * Opt-in Git history reader for the APOSD review. The only place the audit
 * touches Git, and only when `aposd.history.enabled`: it shells out to the
 * installed `git` read-only (`git log`, `git rev-parse`), never runs target
 * code, and reports an explicit state instead of failing the audit.
 */
import type { EffectiveAposdConfig } from "../contract/index.ts";
import type { AposdHistory, HistoryCommit } from "../metrics/aposd-history-types.ts";

export type { AposdHistory, HistoryCommit } from "../metrics/aposd-history-types.ts";

/**
 * Repository configuration can name programs (signature verification, fsmonitor,
 * external diff and textconv drivers); trellis never runs target configuration, so
 * every call switches those off and keeps non-ASCII paths unquoted.
 */
const SAFE = [
	"-c",
	"log.showSignature=false",
	"-c",
	"core.fsmonitor=false",
	"-c",
	"core.quotepath=off",
	"-c",
	"diff.external=",
] as const;

async function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
	try {
		const proc = Bun.spawn(["git", "-C", root, ...SAFE, ...args], {
			stdout: "pipe",
			stderr: "ignore",
			env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
		});
		const out = await new Response(proc.stdout).text();
		return { ok: (await proc.exited) === 0, out };
	} catch {
		return { ok: false, out: "" };
	}
}

/** `git log --name-status` records separated by NUL-framed headers; the new path wins on renames. */
export function parseLog(output: string, bots: ReadonlySet<string>): HistoryCommit[] {
	const commits: HistoryCommit[] = [];
	for (const block of output.split("\u0001").slice(1)) {
		const [header = "", ...rest] = block.split("\n");
		const [sha = "", author = ""] = header.split("\u0000");
		if (sha === "" || bots.has(author)) continue;
		const entries = rest
			.filter((line) => line.trim() !== "")
			.map((line) => ({ status: line.slice(0, 1), path: line.split("\t").at(-1) ?? "" }))
			.filter((entry) => entry.path !== "");
		commits.push({
			sha,
			files: [...new Set(entries.map((e) => e.path))].sort(),
			added: [...new Set(entries.filter((e) => e.status === "A").map((e) => e.path))].sort(),
		});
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
		return {
			...base,
			state: "unavailable",
			reason: "Git is unavailable here: not a repository, no commits, or no git executable",
		};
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
		"--no-ext-diff",
		"--no-textconv",
		"--format=%x01%H%x00%aN",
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
