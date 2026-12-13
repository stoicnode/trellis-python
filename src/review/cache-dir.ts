/** Validation of a `--jev-cache` / `--haiku-cache` directory, shared by the two cached stages. */
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * The absolute cache directory for `path`. Rejects an empty path, a NUL byte and an existing
 * path that is not a directory; a missing directory is allowed (it is created on first write).
 */
export async function resolveCacheDir(path: string, flag: string): Promise<string> {
	if (path.trim() === "" || path.includes("\0")) throw new Error(`${flag} needs a directory path`);
	const dir = resolve(path);
	const info = await stat(dir).catch(() => null);
	if (info !== null && !info.isDirectory()) throw new Error(`${flag} ${path} is not a directory`);
	return dir;
}
