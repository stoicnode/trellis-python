/** Shared fixtures of the commit-fix tests: a temp git repository with scripted commits. */
import { afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import { categoriseCommit } from "./commit-fix.ts";
import { readCommit } from "./commit-fix-git.ts";
import type { CommitFix } from "./commit-fix-types.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export interface Repo {
	root: string;
	/** Write `files` (a null value deletes), stage everything and commit; returns the sha. */
	commit(files: Record<string, string | null>, message: string): Promise<string>;
	/** `git mv` then commit. */
	move(from: string, to: string, message: string): Promise<string>;
}

async function commitAll(root: string, message: string): Promise<string> {
	await runGit(root, ["add", "-A"]);
	const args = ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message];
	await Bun.spawn(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" }).exited;
	return (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
}

export async function newRepo(): Promise<Repo> {
	const root = mkdtempSync(join(tmpdir(), "commit-fix-repo-"));
	roots.push(root);
	await runGit(root, ["init", "-q", "-b", "main"]);
	return {
		root,
		async commit(files, message) {
			for (const [path, text] of Object.entries(files)) {
				if (text === null) rmSync(join(root, path), { force: true });
				else {
					mkdirSync(dirname(join(root, path)), { recursive: true });
					writeFileSync(join(root, path), text);
				}
			}
			return commitAll(root, message);
		},
		async move(from, to, message) {
			mkdirSync(dirname(join(root, to)), { recursive: true });
			await runGit(root, ["mv", from, to]);
			return commitAll(root, message);
		},
	};
}

/** Categorise the commit `hash` of `repo` the way the script does. */
export async function categorise(repo: Repo, hash: string): Promise<CommitFix> {
	const read = await readCommit(repo.root, "r", hash);
	if (!read.ok) throw new Error(read.reason);
	return categoriseCommit(read.input);
}

export const KLASS = (name: string, n: number): string => `class ${name}:
    def __init__(self, x):
        self.x = x
${Array.from({ length: n }, (_, i) => `\n    def m${i}(self, v):\n        return self.x.m${i}(v)\n`).join("")}`;

/** A class that adds work to every call (the Inline Class absorber). */
export const CLIENT = (n: number): string => `class Client:
    def __init__(self, x):
        self.x = x
${Array.from({ length: n }, (_, i) => `\n    def m${i}(self, v):\n        v = str(v).strip()\n        if not v:\n            raise ValueError("empty")\n        return self.x.m${i}(v)\n`).join("")}`;

export const REAL = (k: number): string =>
	Array.from(
		{ length: k },
		(_, j) => `
    def real${j}(self, v):
        out = []
        for i in self.x.items(v):
            if i.ok:
                out.append(i)
        return out
`,
	).join("");

export const READER = (i: number): string => `def read_${i}(path):
    try:
        with open(path) as handle:
            return handle.read()
    except OSError:
        log("failed")
        return None
`;

/** Three functions that repeat one handler, and the same code with the handler written once. */
export const REPEATED = Array.from({ length: 4 }, (_, i) => READER(i)).join("\n\n");
export const CONSOLIDATED = `def _read(path):
    try:
        with open(path) as handle:
            return handle.read()
    except OSError:
        log("failed")
        return None

${Array.from({ length: 4 }, (_, i) => `def read_${i}(path):\n    text = _read(path)\n    return text.strip() if text else ""\n`).join("\n\n")}`;

/** A class the absorber already is at the parent, with one real method. */
export const CLIENT_BEFORE = `class Client:
    def __init__(self, x):
        self.x = x

    def real(self, v):
        out = []
        for i in self.x.items(v):
            if i.ok:
                out.append(i)
        return out
`;

/** Callers of the forwarders m1..m3 of a class, through `svc` (or `svc.x` once they are gone). */
export const USERS = (target: "svc" | "svc.x"): string => `

def use(svc, v):
    a = ${target}.m1(v)
    b = ${target}.m2(v)
    c = ${target}.m3(v)
    return a, b, c
`;

/** A parameter threaded top -> mid -> low, and a function that really works. */
export const CHAIN = `def top(cfg, v):
    return mid(cfg, v)


def mid(cfg, v):
    return low(cfg, v)


def low(cfg, v):
    return cfg.get(v)
`;

export const WORK = `

def work(items):
    total = 0
    for i in items:
        if i.ok:
            total += i.size
    return total
`;

/** Callers of read_0..read_3, which read through the shared handler or its helper. */
export const READERS = (read: (i: number) => string): string => `

def load(path):
    return [${Array.from({ length: 4 }, (_, i) => read(i)).join(", ")}]
`;
