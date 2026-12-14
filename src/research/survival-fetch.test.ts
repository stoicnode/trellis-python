import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	classifyGitError,
	cloneBlobless,
	commitAtOrBefore,
	commitInfo,
	exportScope,
	type GitRunner,
	HARDENED_GIT_ENV,
	hardenedGit,
	isInside,
	monthsBefore,
	prepareWorkDir,
} from "./survival-fetch.ts";
import { history, localClone, offlineGit, REMOTE, roots, temp } from "./survival-git.fixtures.ts";
import { DEFAULT_WINDOWS, type RepoSpec, runRepoWindows } from "./survival-orchestrate.ts";
import { readPyTree } from "./survival-run.ts";

describe("survival fetch", () => {
	test("classifies git errors by cause and never reads digits inside a sha or path", () => {
		expect(classifyGitError("fatal: unable to access: The requested URL returned error: 403")).toBe(
			"host-blocked",
		);
		expect(classifyGitError("CONNECT tunnel failed, response 407")).toBe("host-blocked");
		expect(classifyGitError("fatal: unable to access: 403 Forbidden")).toBe("host-blocked");
		expect(classifyGitError("remote: Repository not found.")).toBe("not-found");
		expect(classifyGitError("The requested URL returned error: 404")).toBe("not-found");
		expect(classifyGitError("fatal: Could not resolve host: x")).toBe("network");
		expect(classifyGitError("operation timed out")).toBe("timeout");
		expect(classifyGitError("weird")).toBe("git-error");
		expect(classifyGitError("fatal: bad object a403b407c1d2 in src/403/x.py")).toBe("git-error");
	});

	test("subtracts calendar months and checks containment", () => {
		expect(monthsBefore("2026-12-13T00:00:00.000Z", 24)).toBe("2024-12-13T00:00:00.000Z");
		expect(isInside("/a/b", "/a/b/c")).toBe(true);
		expect(isInside("/a/b", "/a/b")).toBe(true);
		expect(isInside("/a/b", "/a/b/../c")).toBe(false);
		expect(isInside("/a/b", "/a/bc")).toBe(false);
	});

	test("runs git hardened: no prompt, https only, no hooks, and a timeout that surfaces as timeout", async () => {
		const { root } = await history();
		expect(HARDENED_GIT_ENV.GIT_TERMINAL_PROMPT).toBe("0");
		expect((await hardenedGit(root, ["config", "--get", "core.hooksPath"])).out.trim()).toBe(
			"/dev/null",
		);
		expect((await hardenedGit(root, ["config", "--get", "protocol.allow"])).out.trim()).toBe(
			"never",
		);
		expect((await hardenedGit(root, ["config", "--get", "protocol.https.allow"])).out.trim()).toBe(
			"always",
		);
		const slow = await hardenedGit(root, ["-c", "alias.slow=!sleep 1", "slow"], 100);
		expect(slow.ok).toBe(false);
		expect(classifyGitError(slow.err)).toBe("timeout");
		expect((await hardenedGit("/nonexistent-dir-xyz", ["status"])).ok).toBe(false);
	});

	test("clones with the url after --, only from an https GitHub url, and names the failure", async () => {
		const calls: string[][] = [];
		const record =
			(result: { ok: boolean; out: string; err: string }): GitRunner =>
			async (_cwd, args) => {
				calls.push([...args]);
				return result;
			};
		const parent = temp();
		const blocked = await cloneBlobless(
			REMOTE,
			parent,
			"r",
			record({ ok: false, out: "", err: "fatal: unable to access: returned error: 403" }),
		);
		expect(!blocked.ok && blocked.failure.class).toBe("host-blocked");
		const clone = calls.find((c) => c[0] === "clone");
		expect(clone).toEqual(["clone", "--filter=blob:none", "--no-checkout", "--", REMOTE, "r"]);
		const never = record({ ok: true, out: "", err: "" });
		calls.length = 0;
		for (const bad of [
			"file:///tmp/x",
			"http://github.com/o/r.git",
			"https://evil.example/o/r.git",
			"--upload-pack=x",
			"https://github.com/o/r/../../x",
		]) {
			const refused = await cloneBlobless(bad, parent, "r", never);
			expect(!refused.ok && refused.failure.class).toBe("invalid-input");
		}
		const badName = await cloneBlobless(REMOTE, parent, "../r", never);
		expect(!badName.ok && badName.failure.class).toBe("invalid-input");
		expect(calls).toEqual([]);
		const timedOut = await cloneBlobless(
			REMOTE,
			parent,
			"t",
			record({ ok: false, out: "", err: "git timed out after 5 ms" }),
		);
		expect(!timedOut.ok && timedOut.failure.class).toBe("timeout");
	});

	test("reuses a clone only for the same origin, fetching first", async () => {
		const { root, shas } = await history();
		const parent = temp();
		await localClone(root, parent, "r");
		const seen: string[] = [];
		const watch: GitRunner = (cwd, args, timeoutMs) => {
			seen.push(args[0] ?? "");
			return offlineGit(cwd, args, timeoutMs);
		};
		const reused = await cloneBlobless(REMOTE, parent, "r", watch);
		expect(reused.ok && reused.tip).toBe(shas[2] as string);
		expect(seen).toContain("fetch");
		expect(seen).not.toContain("clone");
		const other = await cloneBlobless("https://github.com/o/other.git", parent, "r", offlineGit);
		expect(!other.ok && other.failure.message).toContain("another origin");
		const failing: GitRunner = (cwd, args, timeoutMs) =>
			args[0] === "fetch"
				? Promise.resolve({ ok: false, out: "", err: "Could not resolve host: github.com" })
				: hardenedGit(cwd, args, timeoutMs);
		const down = await cloneBlobless(REMOTE, parent, "r", failing);
		expect(!down.ok && down.failure.class).toBe("network");
	});

	test("finds the commit before a date, validates its inputs and exports a scope", async () => {
		const { root, shas } = await history();
		const parent = temp();
		const tip = shas[2] as string;
		const old = await commitAtOrBefore(root, tip, "2024-01-01T00:00:00Z");
		expect(old.ok && old.sha).toBe(shas[0] as string);
		expect((await commitAtOrBefore(root, tip, "2020-01-01T00:00:00Z")).ok).toBe(false);
		const flagLike = await commitAtOrBefore(root, "--output=x", "2024-01-01T00:00:00Z");
		expect(!flagLike.ok && flagLike.failure.class).toBe("invalid-input");
		const badDate = await commitAtOrBefore(root, tip, "not a date");
		expect(!badDate.ok && badDate.failure.class).toBe("invalid-input");
		expect((await commitInfo(root, shas[1] as string)).ok).toBe(true);
		expect((await commitInfo(root, "0".repeat(40))).ok).toBe(false);
		const injected = await commitInfo(root, "--output=/tmp/x");
		expect(!injected.ok && injected.failure.class).toBe("invalid-input");
		const dest = join(parent, "out");
		mkdirSync(dest, { recursive: true });
		writeFileSync(join(dest, "stale.txt"), "left over");
		const out = await exportScope(root, shas[0] as string, "pkg", dest);
		expect(out.ok && (await Bun.file(join(out.dir, "a.py")).text())).toContain("class Old");
		expect(await Bun.file(join(dest, "stale.txt")).exists()).toBe(false);
		const missing = await exportScope(root, shas[0] as string, "nope", join(parent, "x"));
		expect(!missing.ok && missing.failure.class).toBe("scope-missing");
		for (const scope of ["../pkg", "/etc", "-x", "pkg/../.."]) {
			const refused = await exportScope(root, shas[0] as string, scope, join(parent, "y"));
			expect(!refused.ok && refused.failure.class).toBe("invalid-input");
		}
		const refusedSha = await exportScope(root, "--bad", "pkg", join(parent, "z"));
		expect(!refusedSha.ok && refusedSha.failure.class).toBe("invalid-input");
		const brokenArchive = await exportScope(
			root,
			shas[0] as string,
			"pkg",
			join(parent, "w"),
			(cwd, args, timeoutMs) =>
				args[0] === "archive"
					? Promise.resolve({ ok: false, out: "", err: "returned error: 403" })
					: hardenedGit(cwd, args, timeoutMs),
		);
		expect(!brokenArchive.ok && brokenArchive.failure.class).toBe("host-blocked");
	});

	test("prepares work directories: private temp by default, never a foreign or writable one", () => {
		const made = prepareWorkDir(undefined, "survival-test");
		roots.push(made);
		expect(statSync(made).isDirectory()).toBe(true);
		const parent = temp();
		const fresh = join(parent, "new", "deep");
		expect(prepareWorkDir(fresh, "x")).toBe(fresh);
		expect(statSync(fresh).mode & 0o777).toBe(0o700);
		expect(prepareWorkDir(fresh, "x")).toBe(fresh);
		const open = join(parent, "open");
		mkdirSync(open);
		chmodSync(open, 0o777);
		expect(() => prepareWorkDir(open, "x")).toThrow("must be a directory you own");
		const file = join(parent, "file");
		writeFileSync(file, "x");
		expect(() => prepareWorkDir(file, "x")).toThrow("must be a directory you own");
		const link = join(parent, "link");
		symlinkSync(fresh, link);
		expect(() => prepareWorkDir(link, "x")).toThrow("must be a directory you own");
	});

	test("reads only regular python files, never following a symbolic link", async () => {
		const root = temp();
		const outside = temp();
		writeFileSync(join(outside, "secret.py"), "SECRET = 1\n");
		mkdirSync(join(root, "sub"));
		writeFileSync(join(root, "a.py"), "A = 1\n");
		writeFileSync(join(root, "sub", "b.py"), "B = 1\n");
		writeFileSync(join(root, "notes.txt"), "x");
		symlinkSync(join(outside, "secret.py"), join(root, "link.py"));
		symlinkSync(outside, join(root, "linked-dir"));
		expect([...(await readPyTree(root)).keys()].sort()).toEqual(["a.py", "sub/b.py"]);
	});

	test("rejects an invalid repository entry before touching git", async () => {
		const work = temp();
		const options = {
			seed: "s",
			cloneRoot: join(work, "c"),
			treeRoot: join(work, "t"),
			windows: DEFAULT_WINDOWS,
			history: false,
			git: async () => {
				throw new Error("git must not run");
			},
		};
		const base: RepoSpec = {
			id: "r",
			remote: REMOTE,
			cohort: "extra",
			scopes: ["pkg"],
			pin: null,
		};
		for (const bad of [
			{ ...base, id: "../r" },
			{ ...base, remote: "file:///x" },
			{ ...base, pin: "--output=x" },
			{ ...base, scopes: ["../x"] },
			{ ...base, scopes: [] },
		]) {
			const result = await runRepoWindows(bad, options);
			expect(result.runs).toEqual([]);
			expect(result.failures[0]?.class).toBe("invalid-input");
		}
	});

	test("runs every window of a repository from one clone and lists repeated pins once", async () => {
		const { root, shas } = await history();
		const work = temp();
		await localClone(root, join(work, "c"), "r").catch(() => undefined);
		mkdirSync(join(work, "c"), { recursive: true });
		await localClone(root, join(work, "c"), "r");
		const options = {
			seed: "s",
			cloneRoot: join(work, "c"),
			treeRoot: join(work, "t"),
			windows: DEFAULT_WINDOWS,
			history: true,
			git: offlineGit,
		};
		const spec = { id: "r", remote: REMOTE, cohort: "extra", scopes: ["pkg"] };
		const result = await runRepoWindows({ ...spec, pin: shas[1] as string }, options);
		expect(result.runs.length + result.failures.length).toBe(3);
		expect(result.failures.map((f) => f.class)).toEqual(["no-such-commit"]);
		expect(result.deduped).toEqual([]);
		const windows = [
			{ label: "24m", months: 24 },
			{ label: "20m", months: 20 },
			{ label: "3m", months: 0 },
		];
		const repeated = await runRepoWindows(
			{ ...spec, pin: shas[2] as string },
			{ ...options, windows },
		);
		// 24m and 20m both land on the oldest commit: one run, the other listed as repeated.
		expect(repeated.deduped).toEqual([{ repo: "r", scope: "pkg", window: "20m", sameAs: "24m" }]);
		expect(repeated.runs.map((r) => `${r.meta.window}:${r.excluded === null}`)).toEqual([
			"24m:true",
			"3m:false",
		]);
		const unreachable = await runRepoWindows({ ...spec, pin: "1".repeat(40) }, options);
		expect(unreachable.failures[0]).toMatchObject({ step: "reference", class: "no-such-commit" });
	});

	test("measures at a pinned latest commit instead of the clone's tip", async () => {
		const { root, shas } = await history();
		const work = temp();
		mkdirSync(join(work, "c"), { recursive: true });
		await localClone(root, join(work, "c"), "r");
		const options = {
			seed: "s",
			cloneRoot: join(work, "c"),
			treeRoot: join(work, "t"),
			windows: [{ label: "3m", months: 0 }],
			history: false,
			git: offlineGit,
		};
		const spec = {
			id: "r",
			remote: REMOTE,
			cohort: "extra",
			scopes: ["pkg"],
			pin: shas[0] as string,
		};
		const pinned = await runRepoWindows(spec, { ...options, tips: { r: shas[1] as string } });
		expect(pinned.runs.map((r) => r.input.latestSha)).toEqual([shas[1] as string]);
		const free = await runRepoWindows(spec, options);
		expect(free.runs.map((r) => r.input.latestSha)).toEqual([shas[2] as string]);
		const missing = await runRepoWindows(spec, { ...options, tips: { r: "1".repeat(40) } });
		expect(missing.failures[0]).toMatchObject({ step: "pinned tip", class: "no-such-commit" });
	});
});
