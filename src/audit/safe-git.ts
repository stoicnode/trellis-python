/**
 * The one read-only Git runner for trellis (audit history and `trellis review`).
 * Repository configuration can name programs (signature verification, fsmonitor,
 * external diff and textconv drivers) and change the diff format
 * (`diff.noprefix`, `diff.mnemonicPrefix`); trellis never runs target
 * configuration, so every call switches those off and pins the output shape.
 */
export const SAFE_GIT_CONFIG = [
	"-c",
	"log.showSignature=false",
	"-c",
	"core.fsmonitor=false",
	"-c",
	"core.quotepath=off",
	"-c",
	"diff.external=",
	"-c",
	"diff.noprefix=false",
	"-c",
	"diff.mnemonicPrefix=false",
] as const;

export interface GitResult {
	ok: boolean;
	out: string;
	err: string;
}

/** Run `git -C root …` read-only; a missing binary is `ok: false`, never a throw. */
export async function runGit(root: string, args: readonly string[]): Promise<GitResult> {
	try {
		const proc = Bun.spawn(["git", "-C", root, ...SAFE_GIT_CONFIG, ...args], {
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
		});
		const [out, err] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		return { ok: (await proc.exited) === 0, out, err };
	} catch (cause) {
		return { ok: false, out: "", err: cause instanceof Error ? cause.message : String(cause) };
	}
}
