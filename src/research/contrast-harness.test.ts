import { afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { injectedTrees, type Trees } from "./contrast.fixtures.ts";
import { item } from "./harness.fixtures.ts";
import { type HarnessEnv, parseArgs } from "./harness-args.ts";
import { main } from "./harness-cli.ts";
import {
	type Answer,
	type Item,
	type Pair,
	RECORD_VERSION,
	type RunRecord,
} from "./model-harness.ts";
import { components } from "./model-harness-direction.ts";
import { shipGate } from "./model-harness-gate.ts";
import { computeMetrics } from "./model-harness-metrics.ts";
import { markdownSummary } from "./model-harness-report.ts";

let trees: Trees | null = null;
afterEach(async () => {
	await trees?.cleanup();
	trees = null;
});

const ROOT = join(import.meta.dir, "../..");

const answers = (id: string, verdict: "supports" | "contradicts", problem: number): Answer[] =>
	[1, 2, 3].map((run) => ({
		item: id,
		run,
		verdict,
		problem,
		usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
	}));

/** `n` routed contrasts of one source, each in its own cluster (or all in one) and read right. */
function contrasts(
	source: Item["source"],
	n: number,
	cluster: (i: number) => string,
	tag: string = source,
) {
	const items: Item[] = [];
	const out: Answer[] = [];
	const pairs: Pair[] = [];
	for (let i = 0; i < n; i += 1) {
		items.push(
			item(`${tag}-v${i}`, "needs-model", "yes", { source }),
			item(`${tag}-c${i}`, "exempt", "no", { source }),
		);
		out.push(
			...answers(`${tag}-v${i}`, "supports", 0.9),
			...answers(`${tag}-c${i}`, "contradicts", 0.1),
		);
		pairs.push({
			violation: `${tag}-v${i}`,
			clean: `${tag}-c${i}`,
			kind: "shallow-module",
			cluster: cluster(i),
		});
	}
	return { items, answers: out, pairs };
}

function recordOf(parts: ReturnType<typeof contrasts>[]): RunRecord {
	return {
		version: RECORD_VERSION,
		rubric: "r",
		model: "m",
		juror: "jev",
		arm: "force-all",
		preamble: "off",
		runs: 3,
		items: parts.flatMap((p) => p.items).map(({ packets: _p, spans: _s, ...meta }) => meta),
		pairs: parts.flatMap((p) => p.pairs),
		answers: parts.flatMap((p) => p.answers),
		failures: [],
		abort: null,
		spend: {
			requests: 0,
			failures: 0,
			inputTokens: 0,
			outputTokens: 0,
			usd: 0,
			elapsedMs: 0,
			skippedByCap: 0,
		},
	};
}

describe("contrast clusters", () => {
	test("count contrasts of one repository file as one independent contrast", () => {
		const pairs: Pair[] = [
			{ violation: "a", clean: "x", kind: "shallow-module", cluster: "r:f.py" },
			{ violation: "b", clean: "y", kind: "shallow-module", cluster: "r:f.py" },
			{ violation: "c", clean: "z", kind: "shallow-module", cluster: "r:g.py" },
			{ violation: "d", clean: "w", kind: "shallow-module" },
		];
		const groups = components(pairs);
		expect(groups.get("a")).toBe(groups.get("b"));
		expect(new Set(groups.values()).size).toBe(3);
	});
});

describe("contrasts sharing a clean unit", () => {
	test("count once, by the clean unit's tip location", () => {
		const pairs: Pair[] = [
			{
				violation: "a",
				clean: "x",
				kind: "shallow-module",
				cluster: "r:f.py",
				cleanCluster: "r:t/m.py",
			},
			{
				violation: "b",
				clean: "y",
				kind: "shallow-module",
				cluster: "r:g.py",
				cleanCluster: "r:t/m.py",
			},
			{
				violation: "c",
				clean: "z",
				kind: "shallow-module",
				cluster: "r:h.py",
				cleanCluster: "r:t/n.py",
			},
		];
		const groups = components(pairs);
		expect(groups.get("a")).toBe(groups.get("b"));
		expect(new Set(groups.values()).size).toBe(2);
		const real = contrasts("real-contrast", 8, (i) => `r:f${i}.py`);
		const shared = {
			...real,
			pairs: real.pairs.map((p) => ({ ...p, cleanCluster: "r:tip/m.py" })),
		};
		const group = computeMetrics(recordOf([shared])).groups.find(
			(g) => g.source === "real-contrast" && g.kind === "all",
		);
		expect(group?.routed.direction.independent).toBe(1);
	});
});

describe("held-out real contrasts", () => {
	test("never enter the direction or the gate, only the held-out aggregate", () => {
		const open = contrasts("real-contrast", 3, (i) => `r:o${i}.py`);
		const held = contrasts("real-contrast", 5, (i) => `r:h${i}.py`, "held");
		for (const it of held.items) it.holdout = true;
		const metrics = computeMetrics(recordOf([open, held]));
		const group = metrics.groups.find((g) => g.source === "real-contrast" && g.kind === "all");
		expect(group?.routed.direction.pairs).toBe(3);
		expect(group?.routed.direction.independent).toBe(3);
		expect(
			shipGate(metrics, "real-contrast")
				.find((r) => r.kind === "shallow-module")
				?.reasons.join(" "),
		).toContain("3 independent routed contrasts");
		expect(metrics.holdout?.routed.direction.pairs).toBe(0);
		expect(metrics.holdout?.routed.accuracy.items).toBeGreaterThan(0);
	});
});

describe("real-contrast in the gate", () => {
	test("reports the real contrasts alone beside the pooled verdict", () => {
		const real = contrasts("real-contrast", 8, (i) => `r:f${i}.py`);
		const injected = contrasts("injected", 2, (i) => `inj${i}`);
		const metrics = computeMetrics(recordOf([real, injected]));
		const only = shipGate(metrics, "real-contrast").find((r) => r.kind === "shallow-module");
		expect(only?.verdict).toBe("keep");
		expect(shipGate(metrics).find((r) => r.kind === "shallow-module")?.verdict).toBe("keep");
		const text = markdownSummary(metrics, "t");
		expect(text).toContain("(pooled)");
		expect(text).toContain("(real-contrast only)");
		const group = metrics.groups.find((g) => g.source === "real-contrast" && g.kind === "all");
		expect(group?.routed.direction.independent).toBe(8);
	});

	test("does not count eight contrasts of one file as eight", () => {
		const real = contrasts("real-contrast", 8, () => "r:same.py");
		const metrics = computeMetrics(recordOf([real]));
		const row = shipGate(metrics, "real-contrast").find((r) => r.kind === "shallow-module");
		expect(row?.verdict).toBe("insufficient-data");
		expect(row?.reasons.join(" ")).toContain("1 independent routed contrasts");
	});

	test("names pooled only when no real contrast is present", () => {
		const metrics = computeMetrics(recordOf([contrasts("injected", 2, (i) => `i${i}`)]));
		const text = markdownSummary(metrics, "t");
		expect(text).toContain("(pooled)");
		expect(text).not.toContain("real-contrast only");
	});
});

describe("--source real-contrast", () => {
	const env = (): HarnessEnv & { text: string[] } => {
		const text: string[] = [];
		return {
			root: ROOT,
			env: {},
			out: (t) => text.push(t),
			log: () => {},
			fetch: (() => {
				throw new Error("network touched");
			}) as unknown as typeof fetch,
			runProcess: () => {
				throw new Error("process touched");
			},
			text,
		};
	};

	test("takes the contrasts file and the three roots", () => {
		const args = parseArgs([
			"--source",
			"real-contrast",
			"--contrasts",
			"c.json",
			"--prepared-root",
			"p",
			"--latest-root",
			"l",
			"--fixes-root",
			"f",
		]);
		expect([args.contrasts, args.preparedRoot, args.latestRoot, args.fixesRoot]).toEqual([
			"c.json",
			"p",
			"l",
			"f",
		]);
	});

	test("plans a dry run over both sides without any request", async () => {
		trees = await injectedTrees();
		const path = join(trees.root, "contrasts.json");
		await writeFile(path, JSON.stringify([trees.contrast]));
		const io = env();
		await main(
			[
				"--dry-run",
				"--source",
				"real-contrast",
				"--contrasts",
				path,
				"--prepared-root",
				trees.root,
				"--latest-root",
				trees.root,
			],
			io,
		);
		const out = io.text.join("");
		expect(out).toContain("items: 2");
		expect(out).toContain("real-contrast / exception-density / needs-model");
		expect(out).toContain("contrasts: 1");
	});

	test("runs a stubbed juror over the pairs and says the labels are model-made", async () => {
		trees = await injectedTrees();
		const path = join(trees.root, "contrasts.json");
		await writeFile(path, JSON.stringify([trees.contrast]));
		const io = {
			...env(),
			sleep: async () => {},
			runProcess: () => ({
				status: 0,
				stdout: JSON.stringify({
					result: '{"verdict": "supports"}',
					usage: { input_tokens: 50, output_tokens: 4 },
					modelUsage: { "claude-haiku-4-5": {} },
				}),
				stderr: "",
			}),
		};
		await main(
			[
				"--source",
				"real-contrast",
				"--contrasts",
				path,
				"--prepared-root",
				trees.root,
				"--latest-root",
				trees.root,
				"--juror",
				"claude-cli",
				"--arm",
				"force-all",
				"--runs",
				"1",
			],
			io,
		);
		expect(io.text.join("")).toContain("model-labelled by a blind jury");
	});

	test("asks for the contrasts file and says how real-contrast is reported", async () => {
		await expect(main(["--dry-run", "--source", "real-contrast"], env())).rejects.toThrow(
			/needs --contrasts/,
		);
	});
});
