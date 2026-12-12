/** Process and filesystem safety for the injection script (research only). */
import { spawn } from "node:child_process";
import { cp, lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

const TEST_TIMEOUT_MS = 120_000;
const SKIPPED_SEGMENTS = new Set([".git", ".venv", "node_modules", "__pycache__", ".tox"]);

/** Run `command` in `cwd` under a minimal env; true when it exits 0. A timeout kills the whole group. */
export function testsPass(cwd: string, command: string): Promise<boolean> {
	if (command.trim() === "") throw new Error("--test-command must not be empty");
	return new Promise((done) => {
		const child = spawn("sh", ["-c", command], {
			cwd,
			detached: true,
			stdio: "ignore",
			env: {
				PATH: process.env.PATH ?? "/usr/bin:/bin",
				HOME: cwd,
				LANG: process.env.LANG ?? "C.UTF-8",
				PYTHONDONTWRITEBYTECODE: "1",
			},
		});
		const kill = () => {
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				// already gone
			}
		};
		const timer = setTimeout(kill, TEST_TIMEOUT_MS);
		child.on("error", () => {
			clearTimeout(timer);
			done(false);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			kill();
			done(code === 0);
		});
	});
}

/** Copy a package without following symlinks and without VCS or environment directories. */
export async function copyPackage(source: string, dest: string): Promise<void> {
	await cp(source, dest, {
		recursive: true,
		dereference: false,
		verbatimSymlinks: true,
		filter: (p) =>
			!relative(source, p)
				.split(sep)
				.some((seg) => SKIPPED_SEGMENTS.has(seg)),
	});
}

/** The path to write for `file` under `root`, or null when it is (or sits behind) a symlink or escapes `root`. */
export async function writableTarget(root: string, file: string): Promise<string | null> {
	const target = join(root, file);
	try {
		if ((await lstat(target)).isSymbolicLink()) return null;
		const inside = await realpath(target);
		const base = await realpath(root);
		const rel = relative(base, inside);
		return rel.startsWith("..") || isAbsolute(rel) ? null : target;
	} catch {
		return null;
	}
}
