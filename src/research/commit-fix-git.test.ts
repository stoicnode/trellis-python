import { describe, expect, test } from "bun:test";
import { newRepo } from "./commit-fix.fixtures.ts";
import { MAX_FILE_BYTES, readCommit } from "./commit-fix-git.ts";

const big = (): string => `V = 1\n${"# pad\n".repeat(Math.ceil(MAX_FILE_BYTES / 6) + 10)}`;

describe("readCommit size cap", () => {
	test("a file that grows past the cap is skipped, not read as a create", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/a.py": "V = 1\n" }, "init");
		const hash = await repo.commit({ "pkg/a.py": big() }, "grow");
		const read = await readCommit(repo.root, "r", hash);
		expect(read.ok).toBe(false);
		expect(read.ok ? "" : read.reason).toContain("over");
	});

	test("a file that shrinks below the cap is skipped, not read as a delete", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/a.py": big() }, "init");
		const hash = await repo.commit({ "pkg/a.py": "V = 1\n" }, "shrink");
		expect((await readCommit(repo.root, "r", hash)).ok).toBe(false);
	});

	test("an ordinary change reads both sides", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/a.py": "V = 1\n" }, "init");
		const hash = await repo.commit({ "pkg/a.py": "V = 2\n" }, "edit");
		const read = await readCommit(repo.root, "r", hash);
		expect(read.ok && [...read.input.parent.keys(), ...read.input.child.keys()]).toEqual([
			"pkg/a.py",
			"pkg/a.py",
		]);
	});

	test("a missing commit and a root commit are reported, not thrown", async () => {
		const repo = await newRepo();
		const first = await repo.commit({ "pkg/a.py": "V = 1\n" }, "init");
		expect((await readCommit(repo.root, "r", "f".repeat(40))).ok).toBe(false);
		expect((await readCommit(repo.root, "r", first)).ok).toBe(false);
	});
});
