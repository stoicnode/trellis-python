/**
 * Path safety of the contrast tooling (research only). Paths read from `contrasts.json`, `tasks.json`
 * or `task.json` are data, not trusted: a unit must resolve inside the root it names, by name and
 * by real path, and the file read into an excerpt must not be a symlink.
 */
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

/** True when `target` is `root` or lies below it (lexically; resolve symlinks first). */
export function isInside(root: string, target: string): boolean {
	const rel = relative(resolve(root), resolve(target));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The directory `rel` under `root`, or null when it escapes `root` or does not exist. */
export async function safeDir(root: string, rel: string): Promise<string | null> {
	const base = await realpath(resolve(root)).catch(() => null);
	if (base === null) return null;
	const full = resolve(base, rel);
	if (!isInside(base, full)) return null;
	const real = await realpath(full).catch(() => null);
	return real !== null && isInside(base, real) ? full : null;
}

/** The regular file `rel` under `dir` (itself a safe directory), or null for a symlink or escape. */
export async function safeFile(dir: string, rel: string): Promise<string | null> {
	const base = await safeDir(dir, ".");
	if (base === null) return null;
	const full = resolve(base, rel);
	if (!isInside(base, full)) return null;
	const info = await lstat(full).catch(() => null);
	if (info === null || !info.isFile()) return null;
	const real = await realpath(full).catch(() => null);
	return real !== null && isInside(base, real) ? full : null;
}
