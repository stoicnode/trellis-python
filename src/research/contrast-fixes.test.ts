import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { injectedTrees, type Trees } from "./contrast.fixtures.ts";
import { prepareFixes, publicNames, triageReason, verifyFixes } from "./contrast-fixes.ts";
import { loadContrasts } from "./contrast-items.ts";
import { routedId } from "./harness-routed.ts";

let trees: Trees | null = null;
afterEach(async () => {
	await trees?.cleanup();
	trees = null;
});

/** A prepared checkout (`repo/pkg`) holding a routed module, a routed-label list and a manifest. */
async function setup(labels: ("yes" | "no")[] = ["yes"]) {
	trees = await injectedTrees();
	const { root, file, pkg } = trees;
	await mkdir(join(root, "prepared", "repo"), { recursive: true });
	await cp(join(root, "pre", pkg), join(root, "prepared", "repo", "pkg"), { recursive: true });
	const path = `pkg/${file}`;
	const routed = join(root, "routed.json");
	await writeFile(
		routed,
		JSON.stringify(
			labels.map((label, at) => ({
				id: at === 0 ? routedId("repo", path, 1, "exception-density") : `other${at}`,
				kind: "exception-density",
				repo: "repo",
				path: at === 0 ? path : `pkg/other${at}.py`,
				line: 1,
				label,
			})),
		),
	);
	const manifest = join(root, "manifest.json");
	await writeFile(
		manifest,
		JSON.stringify({ repositories: [{ id: "repo", scopes: [{ path: "pkg" }] }] }),
	);
	const out = join(root, "fixes");
	const prepared = await prepareFixes({
		routedPath: routed,
		preparedRoot: join(root, "prepared"),
		manifestPath: manifest,
		outDir: out,
	});
	return { out, prepared, original: join(root, "tip", pkg, file), file };
}

describe("prepareFixes", () => {
	test("writes a work file, a pristine before tree and the task for each yes unit", async () => {
		const { out, prepared, file } = await setup(["yes", "no"]);
		expect(prepared.tasks).toHaveLength(1);
		expect(prepared.notYes).toBe(1);
		const task = prepared.tasks[0];
		const dir = join(out, task?.id ?? "");
		expect(await readFile(join(dir, "work.py"), "utf8")).toBe(
			await readFile(join(dir, "before", file), "utf8"),
		);
		expect(task?.publicNames.length).toBeGreaterThan(0);
		expect(await readFile(join(out, "TASK.md"), "utf8")).toContain("Minimal");
	});

	test("counts a yes unit whose id does not match as unlocatable", async () => {
		trees = await injectedTrees();
		const { root } = trees;
		await writeFile(
			join(root, "r.json"),
			JSON.stringify([
				{
					id: "bad",
					kind: "exception-density",
					repo: "repo",
					path: "pkg/x.py",
					line: 1,
					label: "yes",
				},
			]),
		);
		await writeFile(join(root, "m.json"), JSON.stringify({ repositories: [] }));
		const prepared = await prepareFixes({
			routedPath: join(root, "r.json"),
			preparedRoot: root,
			manifestPath: join(root, "m.json"),
			outDir: join(root, "o"),
		});
		expect(prepared).toMatchObject({ tasks: [], unlocatable: 1 });
	});
});

describe("verifyFixes", () => {
	const verdict = async (edit: (text: string, original: string) => string | null) => {
		const { out, prepared, original } = await setup();
		const id = prepared.tasks[0]?.id ?? "";
		const path = join(out, id, "work.py");
		const next = edit(await readFile(path, "utf8"), await readFile(original, "utf8"));
		if (next === null) await Bun.spawn(["rm", path]).exited;
		else await writeFile(path, next);
		return { ...(await verifyFixes(out)), out, id };
	};

	test("accepts a fix that leaves the routed band and writes an after tree and a candidate", async () => {
		const done = await verdict((_, original) => original);
		expect(done.verdicts).toEqual([{ id: done.id, accepted: true, reasons: [] }]);
		const candidate = done.candidates[0];
		expect(candidate).toMatchObject({ source: "fixes", kind: "exception-density" });
		const loaded = await loadContrasts(
			await (async () => {
				const path = join(done.out, "candidates.json");
				await writeFile(path, JSON.stringify(done.candidates));
				return path;
			})(),
			{ fixesRoot: done.out },
		);
		expect(loaded.items.map((i) => i.triage)).toEqual(["needs-model", "exempt"]);
	});

	test("rejects an unchanged, missing or unparsable work file", async () => {
		expect((await verdict((text) => text)).verdicts[0]?.reasons).toEqual(["work.py is unchanged"]);
		expect((await verdict(() => null)).verdicts[0]?.reasons).toEqual(["work.py is missing"]);
		expect((await verdict((text) => `${text}\ndef (:\n`)).verdicts[0]?.reasons).toEqual([
			"work.py does not parse",
		]);
	});

	test("rejects a fix that drops a public name", async () => {
		const done = await verdict((text) => text.replace(/^(\s*)def ([a-z]\w*)/m, "$1def _$2"));
		expect(done.verdicts[0]?.reasons).toEqual(["public names changed"]);
		expect(done.candidates).toEqual([]);
	});

	test("rejects a fix that changes a public parameter name", async () => {
		const done = await verdict((text) =>
			text.replace(/^(\s*def [a-z]\w*\()(\w+)/m, "$1renamed_$2"),
		);
		expect(done.verdicts[0]?.reasons).toEqual(["public names changed"]);
	});

	test("rejects tampered before/, a tampered task list and a symlinked work file", async () => {
		const { out, prepared, file } = await setup();
		const id = prepared.tasks[0]?.id ?? "";
		await writeFile(join(out, id, "work.py"), "x = 1\n");
		const before = join(out, id, "before", file);
		await writeFile(before, `${await readFile(before, "utf8")}\n# tampered\n`);
		expect((await verifyFixes(out)).verdicts[0]?.reasons).toEqual([
			"before/ does not match the prepared original",
		]);
		const tasks = join(out, "tasks.json");
		await writeFile(tasks, (await readFile(tasks, "utf8")).replace(id, `${id.slice(0, -1)}0`));
		await expect(verifyFixes(out)).rejects.toThrow(/hash recorded at prepare time/);
	});

	test("rejects a task directory or unit path that escapes, and a symlinked work file", async () => {
		const { out, prepared } = await setup();
		const task = prepared.tasks[0];
		const tasks = join(out, "tasks.json");
		const write = async (patch: object) => {
			const text = `${JSON.stringify([{ ...task, ...patch }], null, "\t")}\n`;
			await writeFile(tasks, text);
			await writeFile(
				join(out, "tasks.sha256"),
				`${new Bun.CryptoHasher("sha256").update(text).digest("hex")}\n`,
			);
			return (await verifyFixes(out)).verdicts[0]?.reasons[0];
		};
		expect(await write({ id: "../escape" })).toContain("outside the fixes directory");
		expect(await write({ path: "../work.py" })).toContain("before/ does not match");
		await write({});
		const work = join(out, task?.id ?? "", "work.py");
		await rm(work);
		await symlink(join(out, "TASK.md"), work);
		expect((await verifyFixes(out)).verdicts[0]?.reasons).toEqual(["work.py is missing"]);
	});

	test("rejects a fix that stays routed identically", async () => {
		const done = await verdict((text) => `${text}\nTRELLIS_NOTE = 1\n`);
		expect(done.verdicts[0]?.accepted).toBe(false);
		expect(done.verdicts[0]?.reasons[0]).toContain("routed as before");
	});
});

describe("helpers", () => {
	test("publicNames lists non-private callables and classes, null when unparsable", () => {
		expect(publicNames("class A:\n    def go(self):\n        pass\ndef _p():\n    pass\n")).toEqual(
			["class:class:A", "def:class:A/function:go(self)"],
		);
		expect(publicNames("def (:")).toBeNull();
	});

	test("triageReason accepts a left band or a shrunk flag set and names the rest", () => {
		const routed = { band: "needs-model", bands: ["N1", "N2"] };
		expect(triageReason(null, routed)).toContain("not routed");
		expect(triageReason({ band: "exempt", bands: [] }, routed)).toContain("not routed");
		expect(triageReason(routed, null)).toBeNull();
		expect(triageReason(routed, { band: "exempt", bands: [] })).toBeNull();
		expect(triageReason(routed, { band: "needs-model", bands: ["N1"] })).toBeNull();
		expect(triageReason(routed, { band: "needs-model", bands: ["N3"] })).toContain("grew");
		expect(triageReason(routed, routed)).toContain("routed as before");
		expect(triageReason(routed, { band: "flag", bands: [] })).toContain("moved from needs-model");
		expect(triageReason(routed, { band: "needs-model", bands: ["N1", "N3"] })).toContain("grew");
		expect(triageReason(routed, { band: "needs-model", bands: ["N1", "N2", "N3"] })).toContain(
			"grew",
		);
		const flagged = { band: "flag", bands: ["F1"] };
		expect(triageReason(flagged, { band: "needs-model", bands: ["F1"] })).toContain("moved");
		expect(triageReason(flagged, { band: "exempt", bands: [] })).toBeNull();
	});
});
