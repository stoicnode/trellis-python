import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import { collectCandidates, gitRenames } from "./contrast-collect.ts";
import type { Unit } from "./survival.ts";
import { unitId } from "./survival.ts";
import type { RepoRun } from "./survival-run.ts";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const temp = async (): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "contrast-collect-"));
	dirs.push(dir);
	return dir;
};

const unit: Unit = {
	repository: "r@24m",
	kind: "exception-density",
	path: "m.py",
	owner: "module",
	band: "needs-model",
	sloc: 3,
	handlerModule: true,
};

const run = (pin: string, window: string, excluded: string | null = null): RepoRun => ({
	id: `r@${window}`,
	meta: { repo: "r", window, cohort: "extra", latestDate: null },
	input: {
		remote: "https://github.com/o/r.git",
		pin,
		pinDate: window === "24m" ? "2023-01-01T00:00:00Z" : "2024-06-01T00:00:00Z",
		latestSha: "b".repeat(40),
		scope: "pkg",
	},
	excluded,
	units: [{ ...unit, repository: `r@${window}` }],
	matching: { matched: [], unmatched: [] },
	outcomes: new Map([
		[
			unitId({ ...unit, repository: `r@${window}` }),
			{ outcome: "changed", goneOrChanged: true, actRef: null },
		],
	]),
	pinBadness: new Map(),
	history: { available: true, reason: null, tip: null },
});

describe("collectCandidates", () => {
	test("reads the exported trees and keeps one pair per unit at its oldest pin", async () => {
		const trees = await temp();
		for (const [tree, text] of [
			["24m", "a = 1\n"],
			["12m", "a = 2\n"],
			["tip", "a = 3\n"],
		] as const) {
			await mkdir(join(trees, "r", tree, "pkg"), { recursive: true });
			await writeFile(join(trees, "r", tree, "pkg", "m.py"), text);
		}
		const found = await collectCandidates(
			[run("c".repeat(40), "12m"), run("d".repeat(40), "24m"), run("e".repeat(40), "3m", "same")],
			{
				treeRoot: trees,
				cloneRoot: trees,
				heldout: new Set(),
				renames: async () => new Map(),
			},
		);
		expect(found.before).toBe(2);
		expect(found.candidates).toHaveLength(1);
		expect(found.candidates[0]?.contrast.meta.window).toBe("24m");
	});
});

describe("gitRenames", () => {
	test("reads the pin-to-tip renames inside the scope from the clone", async () => {
		const parent = await temp();
		const root = join(parent, "r");
		await mkdir(join(root, "pkg"), { recursive: true });
		await runGit(root, ["init", "-q", "-b", "main"]);
		const body = Array.from({ length: 12 }, (_, i) => `x${i} = ${i}\n`).join("");
		await writeFile(join(root, "pkg", "old.py"), body);
		const commit = async (message: string): Promise<string> => {
			await runGit(root, ["add", "-A"]);
			await Bun.spawn(
				[
					"git",
					"-C",
					root,
					"-c",
					"user.name=t",
					"-c",
					"user.email=t@t",
					"commit",
					"-q",
					"-m",
					message,
				],
				{ stdout: "pipe", stderr: "pipe" },
			).exited;
			return (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
		};
		const pin = await commit("one");
		await runGit(root, ["mv", "pkg/old.py", "pkg/new.py"]);
		const tip = await commit("two");
		const renames = await gitRenames(
			{ ...run(pin, "24m"), input: { ...run(pin, "24m").input, pin, latestSha: tip } },
			parent,
		);
		expect(renames.get("old.py")).toBe("new.py");
	});
});
