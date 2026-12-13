import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDevised, validatePairs } from "./harness-items.ts";
import { correspondingSpans, loadInjected } from "./harness-items-injected.ts";
import { loadReal, parseCandidate } from "./harness-items-real.ts";
import { dumpRouted, loadRoutedReal, routedId } from "./harness-routed.ts";

const ROOT = join(import.meta.dir, "../..");

describe("loadDevised", () => {
	test("takes triage bands from the real triage and pairs from pairs.json", async () => {
		const { items, pairs } = await loadDevised(join(ROOT, "corpus/aposd-devised"));
		expect(items).toHaveLength(61);
		const byId = new Map(items.map((i) => [i.id, i]));
		expect(byId.get("sm-p03")?.triage).toBe("needs-model");
		expect(byId.get("sm-p03")?.band).toBe("M1");
		expect(byId.get("sm-p01")?.triage).toBe("flag");
		expect(byId.get("sm-n06")?.triage).toBe("exempt");
		expect(byId.get("sm-p10")?.pairRole).toBe("violation");
		expect(pairs.length).toBeGreaterThanOrEqual(8);
		for (const pair of pairs) {
			expect(byId.get(pair.violation)?.label).toBe("yes");
			expect(byId.get(pair.clean)?.label).toBe("no");
		}
	});

	test("builds a packet with the preamble on and one without", async () => {
		const { items } = await loadDevised(join(ROOT, "corpus/aposd-devised"));
		const routed = items.find((i) => i.id === "sm-p03");
		expect(routed?.packets.on.preamble).not.toBeNull();
		expect(routed?.packets.off.preamble).toBeNull();
		expect(routed?.packets.on.id).not.toBe(routed?.packets.off.id);
		expect(routed?.packets.on.record.excerpts[0]?.text).not.toContain("devised");
	});

	test("gives an exempt unit its whole class as the packet", async () => {
		const { items } = await loadDevised(join(ROOT, "corpus/aposd-devised"));
		const exempt = items.find((i) => i.id === "sm-n09");
		expect(exempt?.triage).toBe("exempt");
		expect(exempt?.packets.on.record.excerpts[0]?.text).toContain("class ");
	});
});

describe("loadInjected", () => {
	test("pairs each injected unit with its unmodified twin", async () => {
		const { items, pairs } = await loadInjected(join(ROOT, "corpus/aposd-injection-fixtures"), [
			"h1",
		]);
		expect(pairs).toHaveLength(6);
		expect(items.filter((i) => i.pairRole === "violation").every((i) => i.label === "yes")).toBe(
			true,
		);
		expect(items.filter((i) => i.pairRole === "clean").every((i) => i.label === "no")).toBe(true);
		expect(
			items.filter((i) => i.pairRole === "violation").every((i) => i.triage === "needs-model"),
		).toBe(true);
	});
});

describe("loadReal", () => {
	let dir = "";
	const CLASS = `class Wrapper:
    def __init__(self, inner):
        self.inner = inner

    def one(self, a):
        return self.inner.one(a)

    def two(self, a):
        return self.inner.two(a)

    def three(self, a):
        return self.inner.three(a)
`;
	const candidate = (repo: string, line: number) =>
		`${repo}:pkg/mod.py:${line}:aposd.shallow-module:`;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "harness-real-"));
		for (const repo of ["alpha", "beta"]) {
			await mkdir(join(dir, "prepared", repo, "pkg"), { recursive: true });
			await writeFile(join(dir, "prepared", repo, "pkg", "mod.py"), CLASS);
		}
		await writeFile(
			join(dir, "manifest.json"),
			JSON.stringify({
				repositories: ["alpha", "beta"].map((id) => ({ id, scopes: [{ path: "pkg" }] })),
			}),
		);
		const blind = (n: number) => String(n).padStart(16, "0");
		const labelItem = (n: number, repo: string, label: string | null) => ({
			blindId: blind(n),
			kind: "aposd.shallow-module",
			question: "q",
			focus: "",
			repository: repo,
			path: "pkg/mod.py",
			startLine: 1,
			endLine: 12,
			excerpt: "x",
			label,
			note: "",
		});
		await writeFile(
			join(dir, "labels.json"),
			JSON.stringify({
				version: 1,
				instructions: "i",
				items: [
					labelItem(1, "alpha", "yes"),
					labelItem(2, "beta", "no"),
					labelItem(3, "alpha", "unsure"),
				],
			}),
		);
		const entry = (n: number, repo: string, holdout: boolean) => ({
			blindId: blind(n),
			candidateId: candidate(repo, 1),
			kind: "aposd.shallow-module",
			flagged: true,
			holdout,
		});
		await writeFile(
			join(dir, "key.json"),
			JSON.stringify({
				version: 1,
				seed: "s",
				holdoutRepositories: ["beta"],
				items: [entry(1, "alpha", false), entry(2, "beta", true), entry(3, "alpha", false)],
				pools: [],
				shortfalls: [],
			}),
		);
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const options = (includeHoldout: boolean) => ({
		labelsPath: join(dir, "labels.json"),
		keyPath: join(dir, "key.json"),
		preparedRoot: join(dir, "prepared"),
		manifestPath: join(dir, "manifest.json"),
		includeHoldout,
	});

	test("re-locates yes/no items from source and leaves held-out items out by default", async () => {
		const { items, skipped } = await loadReal(options(false));
		expect(skipped).toEqual({ unsure: 1, unlocatable: 0 });
		expect(items.map((i) => i.id)).toEqual(["real:0000000000000001"]);
		expect(items[0]?.label).toBe("yes");
		expect(items[0]?.source).toBe("real");
		expect(items[0]?.packets.on.record.excerpts[0]?.text).toContain("class Wrapper");
	});

	test("loads held-out items only with the flag and marks them", async () => {
		const { items } = await loadReal(options(true));
		expect(items.map((i) => [i.id, i.holdout])).toEqual([
			["real:0000000000000001", false],
			["real:0000000000000002", true],
		]);
	});

	test("reads only the paths it is given and writes nothing beside them", async () => {
		const { readdir } = await import("node:fs/promises");
		const before = (await readdir(dir)).sort();
		await loadReal(options(true));
		expect((await readdir(dir)).sort()).toEqual(before);
	});

	test("counts a unit with no class at its line as unlocatable", async () => {
		const key = JSON.parse(await readFile(join(dir, "key.json"), "utf8"));
		key.items[0].candidateId = candidate("alpha", 90);
		await writeFile(join(dir, "key.json"), JSON.stringify(key));
		const { items, skipped } = await loadReal(options(false));
		expect(items).toHaveLength(0);
		expect(skipped.unlocatable).toBe(1);
	});

	test("rejects an unreadable candidate id", () => {
		expect(() => parseCandidate("nonsense")).toThrow(/candidate/);
		expect(parseCandidate("r:p/q.py:12:aposd.shallow-module:").startLine).toBe(12);
	});
});

describe("pairs", () => {
	const entries = [
		{ id: "p", kind: "shallow-module", label: "positive" },
		{ id: "n", kind: "shallow-module", label: "negative" },
		{ id: "q", kind: "exception-density", label: "positive" },
	] as const;
	const pair = (
		violation: string,
		clean: string,
		kind: "shallow-module" | "exception-density" = "shallow-module",
	) => ({
		violation,
		clean,
		kind,
	});

	test("validates ids, labels and kinds and errors on a typo", () => {
		expect(() => validatePairs([pair("p", "n")], entries)).not.toThrow();
		expect(() => validatePairs([pair("pp", "n")], entries)).toThrow(/unknown violation/);
		expect(() => validatePairs([pair("p", "nn")], entries)).toThrow(/unknown clean/);
		expect(() => validatePairs([pair("n", "p")], entries)).toThrow(/not positive/);
		expect(() => validatePairs([pair("p", "q")], entries)).toThrow(/not negative/);
		expect(() => validatePairs([pair("p", "n", "exception-density")], entries)).toThrow(/kinds/);
	});

	test("marks devised contrasts whose packets show different shares as shape-confounded", async () => {
		const { pairs } = await loadDevised(join(ROOT, "corpus/aposd-devised"));
		const find = (v: string, c: string) => pairs.find((p) => p.violation === v && p.clean === c);
		expect(find("ed-p10", "ed-n13")?.shapeConfounded).toBe(true);
		expect(find("sm-p10", "sm-n06")?.shapeConfounded).toBeUndefined();
	});

	test("rebuilds an injected clean twin on the corresponding functions", async () => {
		const { items, pairs } = await loadInjected(join(ROOT, "corpus/aposd-injection-fixtures"), [
			"h1",
		]);
		expect(pairs.some((p) => p.shapeConfounded === true)).toBe(false);
		const byId = new Map(items.map((i) => [i.id, i]));
		for (const p of pairs) expect(byId.get(p.clean)?.view).toBe(byId.get(p.violation)?.view);
		const density = pairs.filter((p) => p.kind === "exception-density");
		expect(density.length).toBeGreaterThan(0);
		expect(new Set(density.map((p) => p.clean)).size).toBe(density.length);
	});

	test("finds the same functions in the unmodified source, or nothing", () => {
		const original = "def a():\n    return 1\n\n\ndef b():\n    return 2\n";
		const modified =
			"def a():\n    try:\n        return 1\n    except Exception:\n        return None\n\n\ndef b():\n    return 2\n";
		const spans = correspondingSpans(
			[{ path: "m.py", from: 2, to: 5 }],
			modified,
			original,
			"m.py",
		);
		expect(spans).toEqual([{ path: "m.py", from: 1, to: 2 }]);
		expect(
			correspondingSpans([{ path: "m.py", from: 50, to: 60 }], modified, original, "m.py"),
		).toBeNull();
		expect(
			correspondingSpans(
				[{ path: "m.py", from: 1, to: 2 }],
				modified,
				"def z():\n    pass\n",
				"m.py",
			),
		).toBeNull();
	});
});

describe("routed-real", () => {
	let dir = "";
	let manifestPath = "";
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "harness-routed-"));
		await mkdir(join(dir, "prepared", "alpha"), { recursive: true });
		await cp(join(ROOT, "corpus/aposd-devised"), join(dir, "prepared", "alpha", "pkg"), {
			recursive: true,
		});
		manifestPath = join(dir, "manifest.json");
		await writeFile(
			manifestPath,
			JSON.stringify({ repositories: [{ id: "alpha", scopes: [{ path: "pkg" }] }] }),
		);
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const dump = () => dumpRouted(join(dir, "prepared"), manifestPath);

	test("dumps blind items with only the packet text and a key for the join", async () => {
		const { blind, key } = await dump();
		expect(blind.length).toBeGreaterThan(5);
		expect(blind.map((b) => b.id)).toEqual(key.map((k) => k.id));
		expect(blind.map((b) => b.id)).toEqual([...blind.map((b) => b.id)].sort());
		for (const item of blind) {
			expect(Object.keys(item).sort()).toEqual(["excerpt", "id", "kind", "question"]);
			expect(item.id).toMatch(/^[0-9a-f]{16}$/);
			expect(item.excerpt).toContain("--- file-1");
			expect(item.excerpt).not.toMatch(/needs-model|M1|N1|band|shallowFacts/);
		}
		const row = key[0];
		expect(row && routedId(row.repo, row.path, row.line, row.kind)).toBe(row?.id);
		expect(key.every((k) => /^(M|N)/.test(k.band))).toBe(true);
		const again = await dump();
		expect(again.blind.map((b) => b.id)).toEqual(blind.map((b) => b.id));
	});

	const labelled = async (labels: ("yes" | "no" | "unsure")[]) => {
		const { key } = await dump();
		const list = key.map((k, at) => ({
			id: k.id,
			kind: k.kind,
			repo: k.repo,
			path: k.path,
			line: k.line,
			label: labels[at % labels.length],
		}));
		const path = join(dir, "routed.json");
		await writeFile(path, JSON.stringify(list));
		return { path, list };
	};
	const options = (routedPath: string) => ({
		routedPath,
		preparedRoot: join(dir, "prepared"),
		manifestPath,
	});

	test("loads labelled units through the real triage path, dropping and counting unsure", async () => {
		const { path, list } = await labelled(["yes", "no", "unsure"]);
		const { items, skipped, pairs } = await loadRoutedReal(options(path));
		const unsure = list.filter((l) => l.label === "unsure").length;
		expect(skipped).toEqual({ unsure, unlocatable: 0 });
		expect(items).toHaveLength(list.length - unsure);
		expect(pairs).toEqual([]);
		expect(items.every((i) => i.source === "routed-real" && i.triage === "needs-model")).toBe(true);
		expect(items.some((i) => i.label === "no")).toBe(true);
		const first = items[0];
		expect(first?.packets.on.record.excerpts[0]?.text.length).toBeGreaterThan(0);
	});

	test("counts a unit as unlocatable when the id, class or file does not match", async () => {
		const { path, list } = await labelled(["yes"]);
		const first = list[0];
		const bad = [
			{ ...first, id: "0000000000000000" },
			{ ...first, repo: "ghost" },
			{
				...first,
				line: 9999,
				id: routedId(first?.repo ?? "", first?.path ?? "", 9999, first?.kind ?? "shallow-module"),
			},
		];
		await writeFile(path, JSON.stringify(bad));
		const { items, skipped } = await loadRoutedReal(options(path));
		expect(items).toHaveLength(0);
		expect(skipped.unlocatable).toBe(3);
	});

	test("rejects a malformed list", async () => {
		const path = join(dir, "bad.json");
		await writeFile(path, JSON.stringify([{ id: "x" }]));
		await expect(loadRoutedReal(options(path))).rejects.toThrow();
	});
});
