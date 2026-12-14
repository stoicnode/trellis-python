import { beforeAll, describe, expect, test } from "bun:test";
import { CLIENT, CLIENT_BEFORE, KLASS, newRepo } from "./commit-fix.fixtures.ts";
import { renderCommitFixReport } from "./commit-fix-report.ts";
import { reposOfManifest, runCommitFix } from "./commit-fix-run.ts";

describe("reposOfManifest", () => {
	test("reads remote or url entries with their scopes and validates them", () => {
		const out = reposOfManifest({
			repositories: [
				{ id: "black", remote: "https://github.com/psf/black.git", scopes: [{ path: "src" }] },
				{ id: "click", url: "https://github.com/pallets/click.git", scopes: [{ path: "src" }] },
				{ id: "none", scopes: [{ path: "src" }] },
			],
		});
		expect(out.map((r) => [r.id, r.scopes])).toEqual([
			["black", ["src"]],
			["click", ["src"]],
		]);
		expect(() =>
			reposOfManifest({ repositories: [{ id: "x", remote: "nope", scopes: [] }] }),
		).toThrow();
	});
});

describe("runCommitFix", () => {
	test("runs end to end on a temp repository and renders the report", async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/w.py": KLASS("Wrap", 4), "pkg/app.py": `${CLIENT_BEFORE}\nV = 1\n` },
			"init",
		);
		await repo.commit(
			{ "pkg/w.py": null, "pkg/app.py": `${CLIENT(4)}\nV = 1\n` },
			"Inline wrapper",
		);
		await repo.commit({ "pkg/extra.py": KLASS("Other", 3) }, "add extra");
		await repo.commit({ "pkg/extra.py": null }, "tidy up");
		await repo.commit({ "pkg/app.py": `${CLIENT(4)}\nV = 2\n` }, "bump");
		const tip = (await Bun.$`git -C ${repo.root} rev-parse HEAD`.text()).trim();
		const logs: string[] = [];
		const result = await runCommitFix({
			seed: "s",
			windowMonths: 24,
			sample: 1,
			maxExamine: 20,
			cloneRoot: repo.root,
			repos: [{ id: "tmp", remote: "https://example.invalid/tmp.git", scopes: [] }],
			open: async () => ({ ok: true, root: repo.root, tip, tipDate: new Date().toISOString() }),
			log: (line) => logs.push(line),
		});
		const by = (source: string) => result.records.filter((r) => r.source === source);
		expect(by("keyword")).toHaveLength(1);
		expect(by("keyword")[0]?.fix.category).toBe("pass-through-class");
		expect(by("control")).toHaveLength(1);
		expect(by("structural")).toHaveLength(1);
		expect(result.meta.repos[0]).toMatchObject({
			repository: "tmp",
			keyword: 1,
			control: 1,
			structural: 1,
			eligible: 4,
		});
		expect(result.meta.failures).toEqual([]);
		expect(logs[0]).toContain("tmp: 1 keyword");
		const report = renderCommitFixReport(result.records, {
			...result.meta,
			seed: "s",
			generated: "2026-01-01",
			windowMonths: 24,
			actref: null,
		});
		expect(report).toContain("## Keyword versus control");
		expect(report).toContain("| pass-through-class |");
	});

	test("records an unopenable repository as a failure and draws nothing from it", async () => {
		const result = await runCommitFix({
			seed: "s",
			windowMonths: 24,
			sample: 1,
			maxExamine: 5,
			cloneRoot: "/tmp",
			repos: [{ id: "bad", remote: "https://example.invalid/bad.git", scopes: [] }],
			open: async () => ({ ok: false, message: "offline" }),
		});
		expect(result.records).toEqual([]);
		expect(result.meta.failures).toEqual([{ repository: "bad", message: "offline" }]);
	});
});

describe("ActRef-only runs and skip reasons", () => {
	// One repository and one run serve every test below; they only read the finished result.
	let shared: Awaited<ReturnType<typeof build>>;
	beforeAll(async () => {
		shared = await build();
	});

	const build = async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/w.py": KLASS("Wrap", 4), "pkg/app.py": `${CLIENT_BEFORE}\nV = 1\n` },
			"init",
		);
		const fix = await repo.commit(
			{ "pkg/w.py": null, "pkg/app.py": `${CLIENT(4)}\nV = 1\n` },
			"Inline wrapper",
		);
		const tests = await repo.commit(
			{ "tests/test_w.py": "def test_a():\n    assert True\n" },
			"tests",
		);
		const docs = await repo.commit({ "README.md": "hi\n" }, "docs");
		const tip = (await Bun.$`git -C ${repo.root} rev-parse HEAD`.text()).trim();
		const opened: string[] = [];
		const entry = (hash: string, id = "act-repo") => ({
			remote: `https://github.com/act/${id}.git`,
			id,
			hash,
			labels: ["Inline Class"],
		});
		const result = await runCommitFix({
			seed: "s",
			windowMonths: 24,
			sample: 1,
			maxExamine: 20,
			cloneRoot: repo.root,
			repos: [{ id: "survival", remote: "https://example.invalid/s.git", scopes: [] }],
			actref: [entry(fix), entry(tests), entry(docs), entry("f".repeat(40)), entry(fix, "lost")],
			actrefOnly: true,
			open: async (spec) => {
				opened.push(spec.id);
				return spec.id === "lost"
					? { ok: false, message: "offline" }
					: { ok: true, root: repo.root, tip, tipDate: new Date().toISOString() };
			},
		});
		return { result, opened, fix };
	};

	test("does not mine the survival repositories and counts each skip reason by name", async () => {
		const { result, opened, fix } = shared;
		expect(opened.sort()).toEqual(["act-repo", "lost"]);
		expect(result.records.map((r) => [r.source, r.fix.hash])).toEqual([["actref", fix]]);
		expect(result.meta.repos).toEqual([]);
		expect(result.meta.skips).toEqual([
			{ reason: "commit not in the clone", count: 1 },
			{ reason: "repository could not be cloned", count: 1 },
			{ reason: "touches no Python file", count: 1 },
			{ reason: "touches only test files", count: 1 },
		]);
	});

	test("omits the arm, comparison and per-repository sections and lists the skips", async () => {
		const { result } = shared;
		const text = renderCommitFixReport(result.records, {
			...result.meta,
			seed: "s",
			generated: "2026-01-01",
			windowMonths: 24,
			actref: { file: "actref.csv", entries: 5, rejected: 0, ignored: 3, shaMismatch: 40 },
		});
		expect(text).toContain("## ActRef commits skipped");
		expect(text).toContain("| touches only test files | 1 |");
		expect(text).toContain("3 rows ignored");
		expect(text).toContain("40 rows had a `sha` that differs");
		for (const gone of ["## Keyword versus control", "## Structural arm", "## Draw per repository"])
			expect(text).not.toContain(gone);
		expect(text).toContain("## Category counts");
	});
});
