import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { item } from "./harness.fixtures.ts";
import { assertOutsideRepo, type HarnessEnv, parseArgs, parseFlags } from "./harness-args.ts";
import { main } from "./harness-cli.ts";
import type { ProcessResult } from "./harness-jurors.ts";
import { runHarness, serializeRecord } from "./model-harness.ts";
import { dryRunText } from "./model-harness-report.ts";

const ROOT = join(import.meta.dir, "../..");

describe("argument validation", () => {
	const bad = (args: string[], message: RegExp) => expect(() => parseArgs(args)).toThrow(message);

	test("rejects unknown flags, stray tokens and a missing value", () => {
		bad(["--bogus"], /unknown argument --bogus/);
		bad(["devised"], /unknown argument devised/);
		bad(["--runs"], /needs a value/);
		bad(["--runs", "--dry-run"], /needs a value/);
	});

	test("requires finite positive numbers where numbers are taken", () => {
		for (const flag of ["--max-usd", "--price-in", "--price-out", "--runs"])
			for (const value of ["0", "-1", "abc", "Infinity", "NaN", ""])
				expect(() => parseArgs([flag, value])).toThrow(/invalid/);
		bad(["--runs", "1.5"], /integer/);
		bad(["--min-delta", "-0.1"], /min-delta/);
		bad(["--max-consecutive", "0"], /invalid/);
	});

	test("validates the enums with zod", () => {
		bad(["--arm", "all"], /arm/);
		bad(["--preamble", "maybe"], /preamble/);
		bad(["--juror", "gpt"], /juror/);
		bad(["--source", "devised,nope"], /source/);
		const ok = parseArgs([
			"--arm",
			"force-all",
			"--preamble",
			"off",
			"--runs",
			"3",
			"--max-usd",
			"0.5",
		]);
		expect([ok.arm, ok.preamble, ok.runs, ok.maxUsd]).toEqual(["force-all", "off", 3, 0.5]);
	});

	test("takes defaults and the boolean flags", () => {
		const args = parseArgs(["--dry-run", "--resume", "--allow-in-repo"]);
		expect([args.arm, args.preamble, args.runs, args.maxUsd, args.minDelta]).toEqual([
			"triage",
			"on",
			5,
			2,
			0.1,
		]);
		expect([args.dryRun, args.resume, args.allowInRepo]).toEqual([true, true, true]);
		expect(
			parseFlags(["--a", "1", "--b"], { values: ["--a"], bools: ["--b"] }).values.get("--a"),
		).toBe("1");
	});

	test("keeps records out of the git work tree unless allowed", () => {
		expect(() => assertOutsideRepo(join(ROOT, "x.json"), ROOT, false)).toThrow(/git work tree/);
		expect(() => assertOutsideRepo(join(ROOT, "x.json"), ROOT, true)).not.toThrow();
		expect(() => assertOutsideRepo(join(tmpdir(), "x.json"), ROOT, false)).not.toThrow();
	});
});

describe("harness cli", () => {
	let dir = "";
	let touched: string[] = [];
	let requests: string[] = [];
	const env = (
		extra: Partial<HarnessEnv> = {},
	): HarnessEnv & { text: string[]; logs: string[] } => {
		const text: string[] = [];
		const logs: string[] = [];
		return {
			root: ROOT,
			env: {},
			out: (t) => text.push(t),
			log: (t) => logs.push(t),
			fetch: (() => {
				touched.push("fetch");
				throw new Error("network touched");
			}) as unknown as typeof fetch,
			runProcess: () => {
				touched.push("process");
				throw new Error("process touched");
			},
			sleep: async () => {},
			...extra,
			text,
			logs,
		};
	};
	/** A Decisions endpoint that answers every packet in the request as a clear yes. */
	const jevFetch = (async (_url: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as { state: { records: { id: string }[] } };
		const id = body.state.records[0]?.id ?? "";
		requests.push(id);
		return Response.json({
			model: "liquid/d1.3-ultra",
			answers: { [`${id}__problem`]: { noul: 0.9 }, [`${id}__evidence`]: { noul: 0.8 } },
			usage: { input_tokens: 500, output_tokens: 20, cost: 0.001 },
		});
	}) as unknown as typeof fetch;
	const cliOk = (): ProcessResult => ({
		status: 0,
		stdout: JSON.stringify({
			result: '{"verdict": "supports"}',
			usage: { input_tokens: 50, output_tokens: 4 },
			modelUsage: { "claude-haiku-4-5": {} },
		}),
		stderr: "",
	});

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "harness-cli-"));
		touched = [];
		requests = [];
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	test("dry run prints counts and costs without a key, a client or a request", async () => {
		const io = env();
		await main(["--dry-run", "--source", "devised"], io);
		const out = io.text.join("");
		expect(out).toContain("items: 61");
		expect(out).toContain("needs-model M1");
		expect(out).toContain("shape-confounded");
		expect(out).toMatch(/force-all\s+preamble on\s+requests\s+305/);
		expect(touched).toEqual([]);
	});

	test("dry run lists held-out items only in aggregate", () => {
		const items = [
			item("open", "needs-model", "yes"),
			item("secret-held", "needs-model", "no", { holdout: true }),
		];
		const text = dryRunText(items, 2, () => 0.01, true);
		expect(text).toContain("held-out, aggregate only: 1");
		expect(text).not.toContain("secret-held");
		expect(text).toContain("open");
	});

	test("replays a record offline, compares preambles and fails on a rubric mismatch", async () => {
		const stub = {
			name: "stub",
			model: "m",
			rubric: "stub-rubric",
			worstCaseUsd: () => 0,
			ask: async () => ({
				verdict: "supports" as const,
				usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
			}),
		};
		const items = [item("a", "needs-model", "yes"), item("b", "exempt", "no")];
		const base = { runs: 2, maxUsd: 1, pairs: [], arm: "force-all" } as const;
		const off = await runHarness(items, stub, { ...base, preamble: "off" });
		const on = await runHarness(items, stub, { ...base, preamble: "on" });
		const path = join(dir, "r.json");
		await writeFile(path, serializeRecord(off));
		await expect(main(["--replay", path], env())).rejects.toThrow(/rubric/);
		const { CLI_RUBRIC } = await import("./harness-jurors.ts");
		const cli = (r: typeof off) =>
			serializeRecord({ ...r, juror: "claude-cli", rubric: CLI_RUBRIC });
		await writeFile(path, cli(off));
		await writeFile(join(dir, "on.json"), cli(on));
		const io = env();
		await main(["--replay", `${path},${join(dir, "on.json")}`, "--json", join(dir, "m.json")], io);
		expect(io.text.join("")).toContain("preamble check");
		expect(io.text.join("")).toContain("Ship gate");
		expect(JSON.parse(await readFile(join(dir, "m.json"), "utf8"))).toHaveLength(2);
		await expect(main(["--replay", path, "--json", join(ROOT, "m.json")], env())).rejects.toThrow(
			/git work tree/,
		);
		expect(touched).toEqual([]);
	});

	test("refuses a live jev run without OPENROUTER_API_KEY and a record path in the repo", async () => {
		await expect(main(["--source", "devised"], env())).rejects.toThrow(/OPENROUTER_API_KEY/);
		await expect(main(["--record", join(ROOT, "r.json")], env())).rejects.toThrow(/git work tree/);
	});

	test("runs jev live with a stubbed fetch, writes the record and resumes without asking again", async () => {
		const record = join(dir, "jev.json");
		const io = env({ env: { OPENROUTER_API_KEY: "sk-test" }, fetch: jevFetch });
		const args = ["--source", "devised", "--runs", "2", "--preamble", "off", "--record", record];
		await main([...args, "--json", join(dir, "m.json")], io);
		const first = requests.length;
		expect(first).toBeGreaterThan(10);
		const text = await readFile(record, "utf8");
		expect(text).not.toContain("sk-test");
		expect(JSON.parse(text).answers).toHaveLength(first);
		expect(io.text.join("")).toContain("reported: liquid/d1.3-ultra");
		expect(JSON.parse(await readFile(join(dir, "m.json"), "utf8")).spend.requests).toBe(first);
		await main([...args, "--resume"], io);
		expect(requests).toHaveLength(first);
		await expect(main(["--source", "devised", "--resume"], io)).rejects.toThrow(
			/--resume needs --record/,
		);
	});

	test("runs the claude-cli juror through the injected process runner", async () => {
		const io = env({ runProcess: cliOk });
		const record = join(dir, "cli.json");
		await main(
			["--juror", "claude-cli", "--source", "devised", "--runs", "1", "--record", record],
			io,
		);
		const parsed = JSON.parse(await readFile(record, "utf8"));
		expect(parsed.juror).toBe("claude-cli");
		expect(parsed.answers[0].reportedModel).toBe("claude-haiku-4-5");
		expect(parsed.spend.usd).toBe(0);
		expect(touched).toEqual([]);
	});

	test("aborts on repeated auth failures after writing what it has", async () => {
		const io = env({
			runProcess: () => ({
				status: 1,
				stdout: JSON.stringify({
					result: "Invalid API key",
					is_error: true,
					api_error_status: 401,
				}),
				stderr: "",
			}),
		});
		const record = join(dir, "abort.json");
		await expect(
			main(["--juror", "claude-cli", "--source", "devised", "--runs", "1", "--record", record], io),
		).rejects.toThrow(/aborted after 5 consecutive "auth"/);
		expect(JSON.parse(await readFile(record, "utf8")).failures).toHaveLength(5);
	});

	test("takes real-item and routed-item paths from the command line only", async () => {
		await expect(main(["--dry-run", "--source", "real"], env())).rejects.toThrow(/--labels/);
		await expect(main(["--dry-run", "--source", "routed-real"], env())).rejects.toThrow(/--routed/);
		for (const file of [
			"harness-cli.ts",
			"harness-items-real.ts",
			"harness-items.ts",
			"harness-routed.ts",
		]) {
			const text = await readFile(join(import.meta.dir, file), "utf8");
			expect(text).not.toContain("aposd-evaluation/data");
		}
	});

	test("loads routed-real items from an owner label list and reports them separately", async () => {
		await mkdir(join(dir, "prepared", "alpha"), { recursive: true });
		await cp(join(ROOT, "corpus/aposd-devised"), join(dir, "prepared", "alpha", "pkg"), {
			recursive: true,
		});
		const manifest = join(dir, "manifest.json");
		await writeFile(
			manifest,
			JSON.stringify({ repositories: [{ id: "alpha", scopes: [{ path: "pkg" }] }] }),
		);
		const { dumpRouted } = await import("./harness-routed.ts");
		const { key } = await dumpRouted(join(dir, "prepared"), manifest);
		const labels = key.map((k, at) => ({
			...k,
			label: at % 2 === 0 ? "yes" : at % 5 === 1 ? "unsure" : "no",
		}));
		const routed = join(dir, "routed.json");
		await writeFile(routed, JSON.stringify(labels.map(({ band: _band, ...row }) => row)));
		const io = env({ runProcess: cliOk });
		await main(
			[
				"--juror",
				"claude-cli",
				"--source",
				"routed-real",
				"--routed",
				routed,
				"--prepared-root",
				join(dir, "prepared"),
				"--manifest",
				manifest,
				"--runs",
				"1",
				"--arm",
				"force-all",
			],
			io,
		);
		const out = io.text.join("");
		expect(out).toContain("all / routed-real");
		expect(out).toContain("labelled unsure");
		expect(out).toContain("not part of the `all` rollups");
	});
});

describe("dump script", () => {
	test("writes blind items and a separate key outside the repo, and refuses a path inside it", async () => {
		const dir = await mkdtemp(join(tmpdir(), "harness-dump-"));
		try {
			await mkdir(join(dir, "prepared", "alpha"), { recursive: true });
			await cp(join(ROOT, "corpus/aposd-devised"), join(dir, "prepared", "alpha", "pkg"), {
				recursive: true,
			});
			const manifest = join(dir, "manifest.json");
			await writeFile(
				manifest,
				JSON.stringify({ repositories: [{ id: "alpha", scopes: [{ path: "pkg" }] }] }),
			);
			const run = (out: string) =>
				Bun.spawnSync(
					[
						"bun",
						join(ROOT, "scripts/aposd-dump-routed.ts"),
						"--prepared-root",
						join(dir, "prepared"),
						"--out",
						out,
						"--manifest",
						manifest,
					],
					{ stderr: "pipe" },
				);
			expect(run(join(dir, "blind.json")).exitCode).toBe(0);
			const blind = JSON.parse(await readFile(join(dir, "blind.json"), "utf8"));
			const key = JSON.parse(await readFile(join(dir, "blind.key.json"), "utf8"));
			expect(blind.length).toBe(key.length);
			expect(key[0]).toHaveProperty("band");
			expect(blind[0]).not.toHaveProperty("band");
			const refused = run(join(ROOT, "blind-test.json"));
			expect(refused.exitCode).toBe(1);
			expect(refused.stderr.toString()).toContain("git work tree");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
