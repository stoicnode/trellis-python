import { describe, expect, test } from "bun:test";
import type { JevPacket } from "../review/jev/packet.ts";
import { item } from "./harness.fixtures.ts";
import {
	AskFailure,
	type Juror,
	type Pair,
	type Reply,
	type RunRecord,
	replayRecord,
	runHarness,
	serializeRecord,
	type Usage,
	type Verdict,
} from "./model-harness.ts";

interface Stub {
	worst?: number;
	cost?: number;
	tokens?: number;
	estimate?: (usage: Usage) => number;
	attempts?: number;
}

/** Scripted juror: `script(id, run)` gives the verdict or throws; `calls` records every ask. */
function scripted(
	script: (id: string, run: number) => Verdict | "throw" | AskFailure,
	stub: Stub = {},
): Juror & { calls: string[] } {
	const calls: string[] = [];
	return {
		name: "stub",
		model: "stub-model",
		rubric: "stub-rubric",
		calls,
		worstCaseUsd: () => stub.worst ?? 0.01,
		...(stub.estimate === undefined ? {} : { estimateUsd: stub.estimate }),
		async ask(packet: JevPacket, run: number): Promise<Reply> {
			calls.push(`${packet.id}#${run}`);
			const verdict = script(packet.id, run);
			if (verdict instanceof AskFailure) throw verdict;
			if (verdict === "throw") throw new Error("boom");
			return {
				verdict,
				usage: { inputTokens: stub.tokens ?? 10, outputTokens: 2, cost: stub.cost ?? 0.01 },
				problem: verdict === "supports" ? 0.9 : 0.1,
				...(stub.attempts === undefined ? {} : { attempts: stub.attempts }),
			};
		},
	};
}

const items = [
	item("a", "needs-model", "yes"),
	item("b", "exempt", "no"),
	item("c", "flag", "yes"),
];
const base = { preamble: "on", runs: 3, maxUsd: 100, pairs: [] as Pair[] } as const;

describe("runHarness", () => {
	test("asks only routed items in the triage arm, run 1..k over all items", async () => {
		const juror = scripted(() => "supports");
		const record = await runHarness(items, juror, { ...base, arm: "triage" });
		expect(juror.calls).toEqual(["a#1", "a#2", "a#3"]);
		expect(record.answers).toHaveLength(3);
		expect(record.spend.requests).toBe(3);
	});

	test("asks every item in the force-all arm, ordered by run first", async () => {
		const juror = scripted(() => "contradicts");
		await runHarness(items, juror, { ...base, arm: "force-all" });
		expect(juror.calls.slice(0, 4)).toEqual(["a#1", "b#1", "c#1", "a#2"]);
		expect(juror.calls).toHaveLength(9);
	});

	test("stops before the request whose worst case would pass the cap", async () => {
		const juror = scripted(() => "supports", { worst: 0.4, cost: 0.4 });
		const record = await runHarness(items, juror, { ...base, arm: "force-all", maxUsd: 1 });
		expect(juror.calls).toEqual(["a#1", "b#1"]);
		expect(record.spend.usd).toBeCloseTo(0.8);
		expect(record.spend.skippedByCap).toBe(7);
	});

	test("stops at the first request when even one would pass the cap", async () => {
		const juror = scripted(() => "supports", { worst: 5 });
		const record = await runHarness(items, juror, { ...base, arm: "force-all", maxUsd: 1 });
		expect(juror.calls).toEqual([]);
		expect(record.spend.skippedByCap).toBe(9);
	});

	test("charges the token estimate when the response reports no cost", async () => {
		const juror = scripted(() => "supports", { worst: 0.2, cost: 0, estimate: () => 0.45 });
		const record = await runHarness(items, juror, { ...base, arm: "force-all", maxUsd: 1 });
		expect(juror.calls).toHaveLength(2);
		expect(record.spend.usd).toBeCloseTo(0.9);
		expect(record.spend.skippedByCap).toBe(7);
	});

	test("charges the worst case when a response reports neither cost nor tokens", async () => {
		const juror = scripted(() => "supports", { worst: 0.4, cost: 0, tokens: 0 });
		const record = await runHarness(items, juror, { ...base, arm: "force-all", maxUsd: 1 });
		expect(juror.calls).toHaveLength(2);
		expect(record.spend.usd).toBeCloseTo(0.8);
	});

	test("counts client retries as requests and charges the failed attempts", async () => {
		const juror = scripted(() => "supports", { worst: 0.1, cost: 0.05, attempts: 3 });
		const record = await runHarness(items, juror, { ...base, arm: "triage", runs: 1 });
		expect(record.spend.requests).toBe(3);
		expect(record.spend.usd).toBeCloseTo(0.05 + 2 * 0.1);
	});

	test("charges a failed request its worst case and keeps going", async () => {
		const juror = scripted((_, run) => (run === 2 ? new AskFailure("http-500", 2) : "supports"), {
			worst: 0.1,
		});
		const record = await runHarness(items, juror, { ...base, arm: "triage" });
		expect(record.spend.failures).toBe(1);
		expect(record.spend.requests).toBe(4);
		expect(record.spend.usd).toBeCloseTo(0.01 * 2 + 0.2);
		expect(record.answers.map((a) => a.run)).toEqual([1, 3]);
		expect(record.failures).toEqual([{ item: "a", run: 2, error: "http-500" }]);
	});

	test("records a plain error by its name only, never its message", async () => {
		const record = await runHarness(
			items,
			scripted(() => "throw"),
			{
				...base,
				arm: "triage",
				maxConsecutive: 10,
			},
		);
		expect(record.failures.every((f) => f.error === "Error")).toBe(true);
		expect(JSON.stringify(record)).not.toContain("boom");
	});

	test("aborts after consecutive identical failures with a clear message", async () => {
		const juror = scripted(() => new AskFailure("http-401"));
		const record = await runHarness(items, juror, { ...base, arm: "force-all", maxConsecutive: 4 });
		expect(juror.calls).toHaveLength(4);
		expect(record.abort).toContain("401");
		expect(record.abort).toContain("API key");
	});

	test("does not abort when failures differ or are interleaved with answers", async () => {
		const juror = scripted((id, run) =>
			(id.charCodeAt(0) + run) % 2 === 0 ? new AskFailure("timeout") : "supports",
		);
		const record = await runHarness(items, juror, { ...base, arm: "force-all", maxConsecutive: 3 });
		expect(record.abort).toBeNull();
	});

	test("records a flipping juror's every raw answer", async () => {
		const juror = scripted((_, run) => (run % 2 === 0 ? "contradicts" : "supports"));
		const record = await runHarness(items, juror, { ...base, arm: "triage" });
		expect(record.answers.map((a) => a.verdict)).toEqual(["supports", "contradicts", "supports"]);
	});

	test("checkpoints after every run and at the end", async () => {
		const seen: number[] = [];
		await runHarness(
			items,
			scripted(() => "supports"),
			{
				...base,
				arm: "triage",
				checkpoint: (r) => void seen.push(r.answers.length),
			},
		);
		expect(seen).toEqual([1, 2, 3, 3]);
	});

	test("resumes a capped record without asking answered items again", async () => {
		const first = scripted(() => "supports", { worst: 0.4, cost: 0.4 });
		const partial = await runHarness(items, first, { ...base, arm: "force-all", maxUsd: 1 });
		const second = scripted(() => "supports");
		const done = await runHarness(items, second, { ...base, arm: "force-all", resume: partial });
		expect(done.answers).toHaveLength(9);
		expect(second.calls).toHaveLength(7);
		expect(second.calls).not.toContain("a#1");
		expect(done.spend.usd).toBeCloseTo(0.8 + 0.07);
	});

	test("refuses to resume a record of another juror or arm", async () => {
		const partial = await runHarness(
			items,
			scripted(() => "supports"),
			{ ...base, arm: "triage" },
		);
		await expect(
			runHarness(
				items,
				scripted(() => "supports"),
				{ ...base, arm: "force-all", resume: partial },
			),
		).rejects.toThrow(/resume/);
	});
});

describe("record replay", () => {
	const make = (): Promise<RunRecord> =>
		runHarness(
			items,
			scripted(() => "supports"),
			{ ...base, arm: "force-all" },
		);

	test("round trips byte-equal", async () => {
		const text = serializeRecord(await make());
		expect(serializeRecord(replayRecord(text, "stub-rubric"))).toBe(text);
	});

	test("rejects a record made under another rubric", async () => {
		const text = serializeRecord(await make());
		expect(() => replayRecord(text, "other-rubric")).toThrow(/rubric/);
	});
});
