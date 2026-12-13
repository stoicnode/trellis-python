import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveCacheDir } from "./cache-dir.ts";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("resolveCacheDir", () => {
	test("returns the absolute path of an existing or missing directory", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-cache-dir-"));
		dirs.push(root);
		expect(await resolveCacheDir(root, "--x")).toBe(root);
		expect(await resolveCacheDir(join(root, "new"), "--x")).toBe(join(root, "new"));
		expect(await resolveCacheDir("rel-cache", "--x")).toBe(resolve("rel-cache"));
	});

	test("rejects empty paths, NUL bytes and files", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-cache-dir-"));
		dirs.push(root);
		const file = join(root, "f.txt");
		await writeFile(file, "x");
		await expect(resolveCacheDir("  ", "--haiku-cache")).rejects.toThrow("--haiku-cache needs");
		await expect(resolveCacheDir("a\0b", "--x")).rejects.toThrow("needs a directory");
		await expect(resolveCacheDir(file, "--x")).rejects.toThrow("is not a directory");
	});
});
