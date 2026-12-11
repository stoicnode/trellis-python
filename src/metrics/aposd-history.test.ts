import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLog } from "../audit/aposd-git.ts";
import { auditWorkspace } from "../audit/index.ts";
import { cleanupRoots, roots } from "./aposd-fixtures.ts";

cleanupRoots();

const BODY = Array.from(
	{ length: 14 },
	(_, i) => `    value_${i} = compute(${i}, options)\n    store.save(value_${i}, label="${i}")`,
).join("\n");
const clone = (name: string, extra = "") =>
	`def ${name}(options, store):\n${BODY}\n${extra}    return store\n`;

function git(root: string, ...args: string[]): void {
	const run = Bun.spawnSync(["git", "-C", root, ...args], {
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "dev",
			GIT_AUTHOR_EMAIL: "dev@example.com",
			GIT_COMMITTER_NAME: "dev",
			GIT_COMMITTER_EMAIL: "dev@example.com",
		},
	});
	if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
}

async function repo(commits: Record<string, string>[], history = true): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-aposd-git-"));
	roots.push(root);
	git(root, "init", "-q");
	await writeFile(
		join(root, "trellis.yaml"),
		`aposd:\n  enabled: true\n  history:\n    enabled: ${history}\n`,
	);
	for (const [i, files] of commits.entries()) {
		for (const [name, content] of Object.entries(files)) await writeFile(join(root, name), content);
		git(root, "add", "-A");
		git(root, "commit", "-q", "-m", `c${i}`);
	}
	return root;
}

describe("aposd git history", () => {
	test("reads a name-status log, dropping bots and keeping the new path of a rename", () => {
		const log =
			"\u0001aaa\u0000dev\n\nM\tx.py\nR100\told.py\tnew.py\n\u0001bbb\u0000bot\n\nA\ty.py\n";
		expect(parseLog(log, new Set(["bot"]))).toEqual([
			{ sha: "aaa", files: ["new.py", "x.py"], added: [] },
		]);
	});

	test("marks clone groups that always changed together as one shared rule", async () => {
		const commits: Record<string, string>[] = [{ "a.py": clone("a"), "b.py": clone("b") }];
		for (let i = 0; i < 3; i += 1)
			commits.push({
				"a.py": clone("a", `    note_${i} = 1\n`),
				"b.py": clone("b", `    note_${i} = 1\n`),
			});
		const report = await auditWorkspace(await repo(commits));
		const found = report.findings.filter((f) => f.kind === "aposd.clone-co-change");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({
			verdict: "shared-rule",
			commitsTouchingAny: 3,
			commitsTouchingTogether: 3,
			granularity: "file",
		});
		expect(report.metrics["aposd.history.clone-groups-shared"]?.value).toBe(1);
		expect(report.metrics["aposd.history.commits"]?.value).toBe(4);
		expect(found[0]?.facts?.ownerKey).toMatch(/^clone:a\.py\|b\.py:\d+#0$/);
	});

	test("never reads absence of co-change as independence", async () => {
		const commits: Record<string, string>[] = [{ "a.py": clone("a"), "b.py": clone("b") }];
		for (let i = 0; i < 3; i += 1) commits.push({ "a.py": clone("a", `    note_${i} = 1\n`) });
		const report = await auditWorkspace(await repo(commits));
		const found = report.findings.find((f) => f.kind === "aposd.clone-co-change");
		expect(found?.facts).toMatchObject({
			verdict: "undetermined",
			commitsTouchingAny: 3,
			commitsTouchingTogether: 0,
		});
	});

	test("flags files that co-change without an import and exempts imported pairs", async () => {
		const commits: Record<string, string>[] = [];
		for (let i = 0; i < 6; i += 1)
			commits.push({
				"keys.py": `KEYS = ${i}\n`,
				"reader.py": `FORMAT = ${i}\n`,
				"lib.py": `from util import helper\nX = ${i}\n`,
				"util.py": `def helper():\n    return ${i}\n`,
			});
		const report = await auditWorkspace(await repo(commits));
		const pairs = report.findings.filter((f) => f.kind === "aposd.co-change-without-import");
		const named = pairs.map((f) => `${f.path}|${f.facts?.other}`);
		expect(named).toContain("keys.py|reader.py");
		expect(named).not.toContain("lib.py|util.py");
		expect(report.metrics["aposd.history.change-amplification"]?.value).toBe(4);
	});

	test("reports history as not requested, and never reads Git, when disabled", async () => {
		const report = await auditWorkspace(await repo([{ "a.py": clone("a") }], false));
		expect(report.metrics["aposd.history.commits"]?.state).toBe("not-applicable");
		expect(report.findings.filter((f) => f.kind === "aposd.clone-co-change")).toEqual([]);
	});

	test("reports unavailable history without failing the audit outside a Git repository", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-aposd-nogit-"));
		roots.push(root);
		await writeFile(
			join(root, "trellis.yaml"),
			"aposd:\n  enabled: true\n  history:\n    enabled: true\n",
		);
		await writeFile(join(root, "a.py"), clone("a"));
		const report = await auditWorkspace(root);
		expect(report.metrics["aposd.history.commits"]).toMatchObject({ state: "incomplete" });
		expect(report.metrics["aposd.history.commits"]?.reason).toContain("Git");
	});

	test("does not count bulk commits or the commit that created the copies as co-change", async () => {
		const commits: Record<string, string>[] = [{ "a.py": clone("a"), "b.py": clone("b") }];
		for (let i = 0; i < 2; i += 1) {
			const bulk: Record<string, string> = {
				"a.py": clone("a", `    r${i} = 1\n`),
				"b.py": clone("b", `    r${i} = 1\n`),
			};
			for (let n = 0; n < 40; n += 1) bulk[`pad${n}.py`] = `X = ${i}\n`;
			commits.push(bulk);
		}
		commits.push({ "a.py": clone("a", "    solo = 1\n") });
		const report = await auditWorkspace(await repo(commits));
		const found = report.findings.find((f) => f.kind === "aposd.clone-co-change");
		expect(found?.facts).toMatchObject({
			verdict: "undetermined",
			commitsTouchingAny: 1,
			commitsTouchingTogether: 0,
		});
	});

	test("keeps non-ASCII file names", async () => {
		const commits: Record<string, string>[] = [];
		for (let i = 0; i < 6; i += 1)
			commits.push({ "naïve.py": `A = ${i}\n`, "reader.py": `B = ${i}\n` });
		const report = await auditWorkspace(await repo(commits));
		const named = report.findings
			.filter((f) => f.kind === "aposd.co-change-without-import")
			.map((f) => `${f.path}|${f.facts?.other}`);
		expect(named).toContain("naïve.py|reader.py");
	});

	test("reports a missing git executable as unavailable history, not an audit failure", async () => {
		const root = await repo([{ "a.py": clone("a") }]);
		const path = process.env.PATH;
		process.env.PATH = "/nonexistent";
		try {
			const report = await auditWorkspace(root);
			expect(report.metrics["aposd.history.commits"]?.state).toBe("incomplete");
			expect(report.metrics["aposd.history.commits"]?.reason).toContain("Git");
		} finally {
			process.env.PATH = path;
		}
	});

	test("ignores signature verification programs named in repository config", async () => {
		const root = await repo([{ "a.py": clone("a") }]);
		git(root, "config", "log.showSignature", "true");
		git(root, "config", "gpg.program", "/nonexistent/program");
		const report = await auditWorkspace(root);
		expect(report.metrics["aposd.history.commits"]?.value).toBe(1);
	});
});
