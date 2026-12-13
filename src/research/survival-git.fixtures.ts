/** Shared git fixtures of the survival tests: temp directories, a dated history, a local clone. */
import { afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import { type GitRunner, hardenedGit } from "./survival-fetch.ts";

export const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export function temp(): string {
	const root = mkdtempSync(join(tmpdir(), "survival-windows-"));
	roots.push(root);
	return root;
}

export async function commit(
	root: string,
	files: Record<string, string>,
	date: string,
): Promise<string> {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	await runGit(root, ["add", "-A"]);
	const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
	const args = ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", `at ${date}`];
	await Bun.spawn(["git", "-C", root, ...args], { env, stdout: "pipe", stderr: "pipe" }).exited;
	return (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
}

const klass = (name: string): string =>
	`class ${name}:\n    def f(self):\n        return 1\n    def g(self):\n        return 2\n`;

export async function history(): Promise<{ root: string; shas: string[] }> {
	const root = temp();
	await runGit(root, ["init", "-q", "-b", "main"]);
	const shas = [
		await commit(root, { "pkg/a.py": klass("Old") }, "2023-01-01T00:00:00Z"),
		await commit(root, { "pkg/a.py": klass("Mid") }, "2024-06-01T00:00:00Z"),
		await commit(root, { "pkg/a.py": klass("New") }, "2025-12-01T00:00:00Z"),
	];
	return { root, shas };
}

export const REMOTE = "https://github.com/o/r.git";

/** The hardened runner with only the network call stubbed (the one true external boundary). */
export const offlineGit: GitRunner = (cwd, args, timeoutMs) =>
	args[0] === "fetch"
		? Promise.resolve({ ok: true, out: "", err: "" })
		: hardenedGit(cwd, args, timeoutMs);

/** A clone of `root` made by plain git, with its origin set to a valid https remote. */
export async function localClone(root: string, parent: string, name: string): Promise<void> {
	const env = { ...process.env, GIT_ALLOW_PROTOCOL: "file" };
	const args = ["-c", "protocol.file.allow=always", "clone", "-q", "--no-checkout"];
	await Bun.spawn(["git", ...args, `file://${root}`, join(parent, name)], {
		env,
		stdout: "pipe",
		stderr: "pipe",
	}).exited;
	await runGit(join(parent, name), ["remote", "set-url", "origin", REMOTE]);
}
