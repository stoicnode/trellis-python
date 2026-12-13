import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheKey, MAX_EXPLANATION, readCache, writeCache } from "./cache.ts";
import type { HaikuClient, HaikuReply } from "./client.ts";
import { runHaikuStage } from "./stage.ts";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const SOURCE =
	"def load(path):\n    raw = open(path).read()\n    return parse(raw)\n\n\ndef parse(raw):\n    return raw.split(',')\n";
const good = {
	category: "temporal-decomposition",
	file: "file-1",
	quote: "raw = open(path).read()\nreturn parse(raw)",
	explanation: "read then parse",
} as const;
const reply = (findings: HaikuReply["findings"], extra: Partial<HaikuReply> = {}): HaikuReply => ({
	findings,
	usage: { inputTokens: 100, outputTokens: 10, cost: 0.001 },
	...extra,
});

async function setup(): Promise<{ root: string; cache: string }> {
	const root = await mkdtemp(join(tmpdir(), "trellis-haiku-cache-"));
	dirs.push(root);
	await writeFile(join(root, "m.py"), SOURCE);
	return { root, cache: join(root, "..", `${root.split("/").pop()}-cache`) };
}

function counting(next: () => HaikuReply | Error): { client: HaikuClient; calls: { n: number } } {
	const calls = { n: 0 };
	return {
		calls,
		client: {
			async ask() {
				calls.n += 1;
				const out = next();
				if (out instanceof Error) throw out;
				return out;
			},
		},
	};
}

const plan = { pairs: [], sweep: ["m.py"] };

describe("haiku cache", () => {
	test("serves a repeated request from the cache at no cost and without a call", async () => {
		const { root, cache } = await setup();
		dirs.push(cache);
		const { client, calls } = counting(() => reply([good]));
		const first = await runHaikuStage(root, plan, { client, cacheDir: cache });
		const second = await runHaikuStage(root, plan, { client, cacheDir: cache });
		expect(calls.n).toBe(1);
		expect(first).toMatchObject({ cachedRequests: 0 });
		expect(second).toMatchObject({
			state: "complete",
			cachedRequests: 1,
			usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
		});
		expect(second.state === "complete" && second.findings).toEqual(
			first.state === "complete" ? first.findings : [],
		);
	});

	test("keys by provider and model so another provider asks again", async () => {
		const { root, cache } = await setup();
		dirs.push(cache);
		const { client, calls } = counting(() => reply([good]));
		await runHaikuStage(root, plan, { client, cacheDir: cache });
		await runHaikuStage(root, plan, {
			client,
			cacheDir: cache,
			provider: "claude-cli",
			model: "haiku",
		});
		expect(calls.n).toBe(2);
		expect(await readdir(cache)).toHaveLength(2);
		const parts = {
			provider: "p",
			model: "m",
			rubric: "r",
			system: "s",
			files: "f",
			instruction: "i",
		};
		expect(cacheKey(parts)).toBe(cacheKey({ ...parts }));
		for (const field of Object.keys(parts) as (keyof typeof parts)[])
			expect(cacheKey({ ...parts, [field]: "other" })).not.toBe(cacheKey(parts));
	});

	test("never caches a refusal, a cut-off or a failed request", async () => {
		const { root, cache } = await setup();
		dirs.push(cache);
		const refused = counting(() => reply([], { skipped: "the model declined (refusal)" }));
		await runHaikuStage(root, plan, { client: refused.client, cacheDir: cache });
		const failing = counting(() => new Error("HTTP 500"));
		const result = await runHaikuStage(root, plan, { client: failing.client, cacheDir: cache });
		expect(result.state).toBe("incomplete");
		expect(await readdir(cache).catch(() => [])).toEqual([]);
		const ok = counting(() => reply([good]));
		await runHaikuStage(root, plan, { client: ok.client, cacheDir: cache });
		expect(ok.calls.n).toBe(1);
	});

	test("writes only findings, with no key, header or path, even with a key in the environment", async () => {
		const { root, cache } = await setup();
		dirs.push(cache);
		const saved = process.env.OPENROUTER_API_KEY;
		process.env.OPENROUTER_API_KEY = "sk-or-test-secret-123";
		try {
			await runHaikuStage(root, plan, {
				client: counting(() => reply([good], { model: "claude-haiku-9" })).client,
				cacheDir: cache,
			});
		} finally {
			if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
			else process.env.OPENROUTER_API_KEY = saved;
		}
		const names = await readdir(cache);
		expect(names).toHaveLength(1);
		const text = await readFile(join(cache, names[0] ?? ""), "utf8");
		expect(Object.keys(JSON.parse(text)).sort()).toEqual(["dropped", "found", "models", "version"]);
		expect(JSON.parse(text).found[0].file).toBe("file-1");
		expect(JSON.parse(text).models).toEqual(["claude-haiku-9"]);
		expect(text).not.toContain(root);
		expect(text).not.toContain("m.py");
		expect(text).not.toContain("sk-or-test-secret-123");
		expect(text).not.toMatch(/authorization/i);
	});

	test("creates the directory 0700 and files 0600 with no leftover temporary file", async () => {
		const { root, cache } = await setup();
		dirs.push(cache);
		await runHaikuStage(root, plan, {
			client: counting(() => reply([good])).client,
			cacheDir: cache,
		});
		expect((await stat(cache)).mode & 0o777).toBe(0o700);
		const names = await readdir(cache);
		expect(names.every((n) => n.endsWith(".json"))).toBe(true);
		expect((await stat(join(cache, names[0] ?? ""))).mode & 0o777).toBe(0o600);
	});

	test("serves identical content at another path from the same entry and records the resolved model", async () => {
		const { root, cache } = await setup();
		dirs.push(cache);
		await writeFile(join(root, "other.py"), SOURCE);
		const { client, calls } = counting(() => reply([good], { model: "claude-haiku-9" }));
		const first = await runHaikuStage(root, plan, { client, cacheDir: cache });
		const second = await runHaikuStage(
			root,
			{ pairs: [], sweep: ["other.py"] },
			{ client, cacheDir: cache },
		);
		expect(calls.n).toBe(1);
		expect(await readdir(cache)).toHaveLength(1);
		expect(first).toMatchObject({ resolvedModels: ["claude-haiku-9"] });
		expect(second).toMatchObject({ cachedRequests: 1, resolvedModels: ["claude-haiku-9"] });
		expect(second.state === "complete" && second.findings[0]?.path).toBe("other.py");
	});

	test("treats a corrupt, tampered or stale file as a miss", async () => {
		const { cache } = await setup();
		dirs.push(cache);
		const files = new Map([["file-1", { path: "m.py", source: SOURCE }]]);
		const entry = {
			found: [
				{
					category: "temporal-decomposition" as const,
					path: "m.py",
					line: 2,
					quote: good.quote,
					explanation: "x",
				},
			],
			dropped: 0,
			models: ["m"],
		};
		await writeCache(cache, "k1", entry, files);
		expect(await readCache(cache, "k1", files, "sweep")).toEqual(entry);
		const other = new Map([["file-1", { path: "m.py", source: "different\n" }]]);
		expect(await readCache(cache, "k1", other, "sweep")).toBeNull();
		expect(await readCache(cache, "k1", new Map(), "sweep")).toBeNull();
		await writeFile(join(cache, "k2.json"), "{not json");
		await writeFile(join(cache, "k3.json"), JSON.stringify({ version: 1, found: [], dropped: 0 }));
		expect(await readCache(cache, "k2", files, "sweep")).toBeNull();
		expect(await readCache(cache, "k3", files, "sweep")).toBeNull();
		expect(await readCache(cache, "absent", files, "sweep")).toBeNull();
		await expect(writeCache(cache, "k4", entry, new Map())).rejects.toThrow("unknown file");
	});

	test("rejects an entry that still verifies but is wrong for the request kind or too long", async () => {
		const { cache } = await setup();
		dirs.push(cache);
		await mkdir(cache, { recursive: true });
		const files = new Map([["file-1", { path: "m.py", source: SOURCE }]]);
		const entry = (category: string, explanation: string) =>
			JSON.stringify({
				version: 2,
				found: [{ category, file: "file-1", line: 2, quote: good.quote, explanation }],
				dropped: 0,
				models: [],
			});
		await writeFile(join(cache, "a.json"), entry("temporal-decomposition", "ok"));
		await writeFile(join(cache, "b.json"), entry("information-leakage", "ok"));
		await writeFile(
			join(cache, "c.json"),
			entry("temporal-decomposition", "x".repeat(MAX_EXPLANATION + 1)),
		);
		await writeFile(join(cache, "d.json"), entry("not-a-category", "ok"));
		// The quote verifies in every case; only the kind, bound and category decide.
		expect(await readCache(cache, "a", files, "sweep")).not.toBeNull();
		expect(await readCache(cache, "a", files, "pair")).toBeNull();
		expect(await readCache(cache, "b", files, "pair")).not.toBeNull();
		expect(await readCache(cache, "c", files, "sweep")).toBeNull();
		expect(await readCache(cache, "d", files, "sweep")).toBeNull();
	});

	test("does not store a result whose explanation is over the bound", async () => {
		const { root, cache } = await setup();
		dirs.push(cache);
		const long = { ...good, explanation: "x".repeat(MAX_EXPLANATION + 1) };
		const result = await runHaikuStage(root, plan, {
			client: counting(() => reply([long])).client,
			cacheDir: cache,
		});
		expect(result.state === "complete" && result.findings).toHaveLength(1);
		expect(await readdir(cache).catch(() => [])).toEqual([]);
	});
});
