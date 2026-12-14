import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { injectedTrees, type Trees } from "./contrast.fixtures.ts";
import { buildContrast, loadContrasts, rootOf } from "./contrast-items.ts";

let trees: Trees | null = null;
afterEach(async () => {
	await trees?.cleanup();
	trees = null;
});

async function load(contrasts: unknown[]) {
	trees = trees ?? (await injectedTrees());
	const path = join(trees.root, "contrasts.json");
	await writeFile(path, JSON.stringify(contrasts));
	return loadContrasts(path, { preparedRoot: trees.root, latestRoot: trees.root });
}

describe("path safety", () => {
	test("counts a side whose path or tree escapes its root as unlocatable", async () => {
		trees = await injectedTrees();
		const base = trees.contrast;
		const escaped = await load([
			{
				...base,
				pairId: "up-path",
				clean: { ...base.clean, path: `../../pre/${base.clean.path}` },
			},
			{ ...base, pairId: "up-dir", violation: { ...base.violation, dir: "../.." } },
			{
				...base,
				pairId: "abs",
				clean: {
					...base.clean,
					path: join(trees.root, "pre", base.clean.dir.slice(4), base.clean.path),
				},
			},
		]);
		expect(escaped.items).toEqual([]);
		expect(escaped.skipped.unlocatable).toBe(3);
	});

	test("refuses a unit file or tree that is a symlink", async () => {
		trees = await injectedTrees();
		const { root, pkg, file, contrast } = trees;
		const real = join(root, "tip", pkg, file);
		const text = await readFile(real, "utf8");
		await writeFile(join(root, "outside.py"), text);
		await rm(join(root, "tip", pkg, file));
		await symlink(join(root, "outside.py"), real);
		expect((await load([contrast])).skipped.unlocatable).toBe(1);
		await rm(real);
		await writeFile(real, text);
		expect((await load([contrast])).skipped.unlocatable).toBe(0);
		const outside = await mkdtemp(join(tmpdir(), "contrast-outside-"));
		try {
			await cp(join(root, "tip", pkg), join(outside, pkg), { recursive: true });
			await symlink(outside, join(root, "link"));
			const viaLink = { ...contrast, clean: { ...contrast.clean, dir: `link/${pkg}` } };
			expect((await load([viaLink])).skipped.unlocatable).toBe(1);
		} finally {
			await rm(outside, { recursive: true, force: true });
		}
	});
});

describe("loadContrasts", () => {
	test("builds both sides through the real triage and packet path", async () => {
		trees = await injectedTrees();
		const { items, pairs, skipped } = await load([trees.contrast]);
		expect(skipped.unlocatable).toBe(0);
		const [violation, clean] = items;
		expect(violation?.source).toBe("real-contrast");
		expect(violation?.triage).toBe("needs-model");
		expect(violation?.label).toBe("yes");
		expect(clean?.label).toBe("no");
		expect(clean?.pairRole).toBe("clean");
		expect(pairs).toEqual([
			expect.objectContaining({
				violation: violation?.id,
				clean: clean?.id,
				cluster: trees.contrast.cluster,
			}),
		]);
		const text = violation?.packets.off.record.excerpts.map((e) => e.file).join();
		expect(text).toContain("file-");
		expect(violation?.packets.off.preamble).toBeNull();
		expect(violation?.packets.on.preamble).not.toBeNull();
	});

	test("shows both sides the same share of their unit", async () => {
		trees = await injectedTrees();
		const { items, pairs } = await load([trees.contrast]);
		expect(items[0]?.view).toBe(items[1]?.view);
		expect(pairs[0]?.shapeConfounded).toBeUndefined();
	});

	test("counts a pair whose tip file is gone as unlocatable", async () => {
		trees = await injectedTrees();
		const gone = { ...trees.contrast, clean: { ...trees.contrast.clean, path: "nope.py" } };
		const missing = {
			...trees.contrast,
			violation: { ...trees.contrast.violation, path: "no.py" },
		};
		const loaded = await load([gone, missing]);
		expect(loaded.skipped.unlocatable).toBe(2);
		expect(loaded.items).toHaveLength(0);
	});

	test("carries the held-out tag onto both items", async () => {
		trees = await injectedTrees();
		const { items } = await load([{ ...trees.contrast, heldout: true }]);
		expect(items.every((i) => i.holdout)).toBe(true);
	});

	test("rejects a contrast file that is not the contract", async () => {
		await expect(load([{ pairId: "x" }])).rejects.toThrow();
	});
});

describe("rootOf", () => {
	test("names the missing root instead of guessing one", async () => {
		trees = await injectedTrees();
		expect(() => rootOf(trees?.contrast as never, "violation", {})).toThrow(/--prepared-root/);
		expect(() => rootOf(trees?.contrast as never, "clean", {})).toThrow(/--latest-root/);
		const fixes = { ...(trees as Trees).contrast, source: "fixes" as const };
		expect(() => rootOf(fixes, "clean", {})).toThrow(/--fixes-root/);
		expect(rootOf(fixes, "clean", { fixesRoot: "/f" })).toBe("/f");
		expect(rootOf(fixes, "violation", { fixesRoot: "/f" })).toBe("/f");
	});

	test("reads a fixes pair from the fixes root alone", async () => {
		trees = await injectedTrees();
		const fixes = { ...trees.contrast, source: "fixes" as const };
		const built = await buildContrast(fixes, { fixesRoot: trees.root }, new Map());
		expect(built.violation?.triage).toBe("needs-model");
		expect(built.clean?.label).toBe("no");
	});
});
