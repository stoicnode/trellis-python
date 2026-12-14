import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildTrees, parseContrasts, planTrees, repoInfos } from "./contrast-trees.ts";
import type { Contrast } from "./contrast-types.ts";
import { history, localClone, offlineGit, REMOTE, temp } from "./survival-git.fixtures.ts";

const infos = (remote = REMOTE) =>
	repoInfos([{ repositories: [{ id: "r", remote, scopes: [{ path: "pkg" }] }] }]);

function contrast(over: Partial<Contrast>): Contrast {
	const side = { repo: "r", dir: "r/x", path: "a.py", owner: "module", line: 1 };
	return {
		pairId: "p",
		kind: "exception-density",
		source: "history",
		cluster: "r:a.py",
		heldout: false,
		violation: { ...side, band: "needs-model" },
		clean: side,
		meta: {},
		...over,
	};
}

function historyContrast(pin: string, tip: string) {
	const base = contrast({ pairId: "pc-1", source: "history" });
	return {
		...base,
		violation: { ...base.violation, repo: "r", dir: "r/24m/pkg" },
		clean: { ...base.clean, repo: "r", dir: "r/tip/pkg" },
		meta: { pin, tip },
	};
}

describe("contrast trees", () => {
	test("plans one export per pin and tip directory and skips fixes", () => {
		const a = historyContrast("a".repeat(40), "b".repeat(40));
		const b = { ...a, pairId: "pc-2" };
		const fixes = contrast({ pairId: "fx-1", source: "fixes" });
		const plan = planTrees([a, b, fixes], infos());
		expect(plan.unresolved).toEqual([]);
		expect(plan.jobs.map((j) => `${j.dest}:${j.scope}:${j.sha.slice(0, 1)}`)).toEqual([
			"r/24m:pkg:a",
			"r/tip:pkg:b",
		]);
	});

	test("reports a contrast whose scope or commit cannot be resolved", () => {
		const noScope = { ...historyContrast("a".repeat(40), "b".repeat(40)), pairId: "pc-x" };
		noScope.clean = { ...noScope.clean, dir: "r/tip/other" };
		const noPin = { ...historyContrast("zz", "b".repeat(40)), pairId: "pc-y" };
		const plan = planTrees([noScope, noPin], infos());
		expect(plan.unresolved).toEqual(["pc-x", "pc-y"]);
	});

	test("first manifest wins and url is an accepted remote key", () => {
		const both = repoInfos([
			{ repositories: [{ id: "r", url: REMOTE, scopes: [{ path: "a" }] }] },
			{ repositories: [{ id: "r", remote: "x", scopes: [{ path: "b" }] }] },
		]);
		expect(both.get("r")).toEqual({ remote: REMOTE, scopes: ["a"] });
		expect(parseContrasts("[]")).toEqual([]);
	});

	test("exports the recorded commits and reports each failure class", async () => {
		const { root, shas } = await history();
		const parent = temp();
		await localClone(root, parent, "r");
		const treeRoot = temp();
		const [oldSha, , tipSha] = shas as [string, string, string];
		const plan = planTrees([historyContrast(oldSha, tipSha)], infos());
		const ok = await buildTrees(plan.jobs, infos(), { cloneRoot: parent, treeRoot }, offlineGit);
		expect(ok.failures).toEqual([]);
		expect(ok.exported).toHaveLength(2);
		expect(readFileSync(join(treeRoot, "r/24m/pkg/a.py"), "utf8")).toContain("class Old");
		expect(readFileSync(join(treeRoot, "r/tip/pkg/a.py"), "utf8")).toContain("class New");

		const missing = historyContrast("c".repeat(40), tipSha);
		const gone = await buildTrees(
			planTrees([missing], infos()).jobs,
			infos(),
			{ cloneRoot: parent, treeRoot: temp() },
			offlineGit,
		);
		expect(gone.failures.map((f) => f.class)).toEqual(["no-such-commit"]);

		const badScope = await buildTrees(
			[{ repo: "r", sha: tipSha, scope: "absent", dest: "r/tip" }],
			infos(),
			{ cloneRoot: parent, treeRoot: temp() },
			offlineGit,
		);
		expect(badScope.failures.map((f) => f.class)).toEqual(["scope-missing"]);

		const job = { repo: "q", sha: tipSha, scope: "pkg", dest: "q/tip" };
		const noRemote = await buildTrees(
			[job, { ...job, dest: "q/old" }, { ...job, repo: "r", dest: "r/x" }],
			infos("http://example.com/x"),
			{ cloneRoot: parent, treeRoot: temp() },
			offlineGit,
		);
		expect(noRemote.failures.map((f) => f.class)).toEqual(["invalid-input", "invalid-input"]);

		const down = await buildTrees(
			planTrees([historyContrast(oldSha, tipSha)], infos()).jobs,
			infos(),
			{ cloneRoot: temp(), treeRoot: temp() },
			() => Promise.resolve({ ok: false, out: "", err: "fatal: Could not resolve host" }),
		);
		expect(down.failures.map((f) => f.class)).toEqual(["network"]);
		expect(existsSync(join(treeRoot, "r/tip/pkg"))).toBe(true);
	});
});
