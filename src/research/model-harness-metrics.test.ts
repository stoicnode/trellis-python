import { describe, expect, test } from "bun:test";
import { item } from "./harness.fixtures.ts";
import {
	type Answer,
	type Item,
	type Pair,
	RECORD_VERSION,
	type RunRecord,
	type Verdict,
} from "./model-harness.ts";
import { components } from "./model-harness-direction.ts";
import { preambleAgreement, SHIP_GATE, shipGate } from "./model-harness-gate.ts";
import { computeMetrics } from "./model-harness-metrics.ts";
import { majority, signTest } from "./model-harness-stats.ts";

const SPEND = {
	requests: 0,
	failures: 0,
	inputTokens: 0,
	outputTokens: 0,
	usd: 0,
	elapsedMs: 0,
	skippedByCap: 0,
};

function record(
	items: Item[],
	answers: Answer[],
	pairs: Pair[] = [],
	extra: Partial<RunRecord> = {},
): RunRecord {
	return {
		version: RECORD_VERSION,
		rubric: "r",
		model: "m",
		juror: "jev",
		arm: "force-all",
		preamble: "off",
		runs: 3,
		items: items.map(({ packets: _p, spans: _s, ...meta }) => meta),
		pairs,
		answers,
		failures: [],
		abort: null,
		spend: SPEND,
		...extra,
	};
}

const answer = (id: string, run: number, verdict: Verdict, problem?: number): Answer => ({
	item: id,
	run,
	verdict,
	...(problem === undefined ? {} : { problem }),
	usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
});

const runs = (id: string, ...verdicts: Verdict[]): Answer[] =>
	verdicts.map((v, i) => answer(id, i + 1, v));

const group = (metrics: ReturnType<typeof computeMetrics>, kind = "all", source = "all") => {
	const found = metrics.groups.find((g) => g.kind === kind && g.source === source);
	if (found === undefined) throw new Error("no group");
	return found;
};

describe("majority", () => {
	test("needs a strict majority and otherwise says uncertain", () => {
		expect(majority(["supports", "supports", "contradicts"])).toBe("supports");
		expect(majority(["supports", "contradicts"])).toBe("uncertain");
		expect(majority(["uncertain", "uncertain", "supports"])).toBe("uncertain");
	});
});

describe("signTest", () => {
	test("gives the exact two-sided p-value", () => {
		expect(signTest(8, 0)).toBeCloseTo(0.0078125, 6);
		expect(signTest(5, 5)).toBe(1);
		expect(signTest(0, 0)).toBeNull();
	});
});

describe("accuracy", () => {
	test("never counts an uncertain majority as correct and reports the unsure rate", () => {
		const items = [
			item("p", "needs-model", "yes"),
			item("q", "needs-model", "no"),
			item("r", "needs-model", "yes"),
		];
		const answers = [
			...runs("p", "supports", "supports", "supports"),
			...runs("q", "uncertain", "uncertain", "uncertain"),
			...runs("r", "contradicts", "contradicts", "supports"),
		];
		const all = group(computeMetrics(record(items, answers))).accuracy;
		expect(all.accuracy.value).toBeCloseTo(1 / 3);
		expect(all.precision.value).toBe(1);
		expect(all.recall.value).toBeCloseTo(1 / 2);
		expect(all.unsure.value).toBeCloseTo(1 / 3);
	});

	test("keeps an item with no answer in the denominator as no answer", () => {
		const items = [item("p", "needs-model", "yes"), item("q", "needs-model", "no")];
		const metrics = computeMetrics(record(items, runs("p", "supports", "supports", "supports")));
		const accuracy = group(metrics).accuracy;
		expect(accuracy.items).toBe(2);
		expect(accuracy.noAnswer).toBe(1);
		expect(accuracy.accuracy.value).toBe(0.5);
		expect(accuracy.unsure.value).toBe(0.5);
	});
});

describe("stability", () => {
	test("counts k/k agreement, flip rate and the SD of problem", () => {
		const items = [item("s", "needs-model", "yes"), item("t", "needs-model", "no")];
		const answers = [
			answer("s", 1, "supports", 0.9),
			answer("s", 2, "supports", 0.9),
			answer("s", 3, "supports", 0.9),
			answer("t", 1, "supports", 0.8),
			answer("t", 2, "contradicts", 0.2),
			answer("t", 3, "contradicts", 0.2),
		];
		const stability = group(computeMetrics(record(items, answers))).stability;
		expect(stability.unanimous.value).toBe(0.5);
		expect(stability.meanFlipRate).toBeCloseTo(1 / 6);
		expect(stability.meanProblemSd).toBeCloseTo((0 + 0.2828) / 2, 3);
	});

	test("leaves failed and truncated items out and counts them separately", () => {
		const items = [
			item("s", "needs-model", "yes"),
			item("f", "needs-model", "no"),
			item("u", "needs-model", "no"),
		];
		const answers = [
			...runs("s", "supports", "supports", "supports"),
			...runs("f", "supports", "supports"),
			...runs("u", "uncertain", "uncertain", "uncertain").map((a) => ({ ...a, truncated: true })),
		];
		const stability = group(computeMetrics(record(items, answers))).stability;
		expect(stability.items).toBe(1);
		expect(stability.unanimous.value).toBe(1);
		expect(stability.incomplete).toBe(1);
		expect(stability.truncated).toBe(1);
	});
});

describe("contrast direction", () => {
	const items = [
		item("v1", "needs-model", "yes", { pairId: "x", pairRole: "violation" }),
		item("c1", "exempt", "no", { pairId: "x", pairRole: "clean" }),
		item("v2", "needs-model", "yes"),
		item("c2", "exempt", "no"),
		item("v3", "needs-model", "yes"),
		item("c3", "exempt", "no"),
	];
	const pairs: Pair[] = [
		{ violation: "v1", clean: "c1", kind: "shallow-module" },
		{ violation: "v2", clean: "c2", kind: "shallow-module" },
		{ violation: "v3", clean: "c3", kind: "shallow-module" },
	];
	test("counts right, wrong and tied contrasts", () => {
		const answers = [
			answer("v1", 1, "supports", 0.9),
			answer("c1", 1, "contradicts", 0.1),
			answer("v2", 1, "contradicts", 0.2),
			answer("c2", 1, "supports", 0.8),
			answer("v3", 1, "uncertain", 0.5),
			answer("c3", 1, "uncertain", 0.5),
		];
		const direction = group(computeMetrics(record(items, answers, pairs))).direction;
		expect([direction.right, direction.wrong, direction.tie]).toEqual([1, 1, 1]);
		expect(direction.signTestP).toBe(1);
	});

	test("needs a mean gap of the minimum delta or a verdict difference to call a direction", () => {
		const small = [
			answer("v1", 1, "uncertain", 0.55),
			answer("c1", 1, "uncertain", 0.5),
			answer("v2", 1, "supports", 0.55),
			answer("c2", 1, "uncertain", 0.5),
			answer("v3", 1, "uncertain", 0.5),
			answer("c3", 1, "uncertain", 0.5),
		];
		const direction = group(computeMetrics(record(items, small, pairs))).direction;
		expect([direction.right, direction.wrong, direction.tie]).toEqual([1, 0, 2]);
		const loose = group(computeMetrics(record(items, small, pairs), 0.01)).direction;
		expect(loose.right).toBe(3 - 1);
	});

	test("counts contrasts that share a unit once", () => {
		const shared: Pair[] = [
			{ violation: "v1", clean: "c1", kind: "shallow-module" },
			{ violation: "v2", clean: "c1", kind: "shallow-module" },
			{ violation: "v3", clean: "c3", kind: "shallow-module" },
		];
		expect(new Set(components(shared).values()).size).toBe(2);
		const answers = items.flatMap((i) =>
			runs(i.id, i.label === "yes" ? "supports" : "contradicts", "supports", "supports").map(
				(a) => ({ ...a, problem: i.label === "yes" ? 0.9 : 0.1 }),
			),
		);
		const direction = group(computeMetrics(record(items, answers, shared))).direction;
		expect(direction.pairs).toBe(3);
		expect(direction.independent).toBe(2);
	});

	test("skips a pair whose twin was never answered", () => {
		const answers = [answer("v1", 1, "supports", 0.9)];
		const direction = group(computeMetrics(record(items, answers, pairs))).direction;
		expect(direction.pairs).toBe(0);
		expect(direction.unanswered).toBe(3);
	});

	test("leaves shape-confounded contrasts out of the routed population only", () => {
		const confounded = pairs.map((p) => ({ ...p, shapeConfounded: true }));
		const answers = items.flatMap((i) => runs(i.id, "supports", "supports", "supports"));
		const g = group(computeMetrics(record(items, answers, confounded)));
		expect(g.direction.pairs).toBe(3);
		expect(g.routed.direction.pairs).toBe(0);
		expect(g.routed.direction.confounded).toBe(3);
	});
});

describe("end to end", () => {
	test("covers the same items in every column; an unanswered unit is no answer", () => {
		const items = [
			item("f", "flag", "yes"),
			item("e", "exempt", "no"),
			item("m1", "needs-model", "yes"),
			item("m2", "needs-model", "no"),
		];
		const answers = [
			...runs("m1", "supports", "supports", "supports"),
			...runs("m2", "supports", "supports", "contradicts"),
		];
		const end = group(computeMetrics(record(items, answers, [], { arm: "triage" }))).endToEnd;
		expect(end.deterministicOnly.accuracy.value).toBe(0.75);
		expect(end.triageThenModel.accuracy.value).toBe(0.75);
		expect(end.modelOnly.items).toBe(4);
		expect(end.modelOnly.noAnswer).toBe(2);
		expect(end.triageThenModel.items).toBe(4);
		expect(end.decidedBy.deterministic).toBe(0.5);
	});

	test("counts a routed item the model never answered as no answer", () => {
		const items = [item("m1", "needs-model", "yes"), item("m2", "needs-model", "no")];
		const end = group(
			computeMetrics(record(items, runs("m1", "supports", "supports", "supports"))),
		).endToEnd;
		expect(end.triageThenModel.noAnswer).toBe(1);
		expect(end.triageThenModel.items).toBe(2);
	});
});

describe("holdout", () => {
	test("appears only as one aggregate and never in the groups", () => {
		const items = [
			item("o", "needs-model", "yes"),
			item("h", "needs-model", "yes", { holdout: true }),
		];
		const answers = [
			...runs("o", "supports", "supports", "supports"),
			...runs("h", "contradicts", "contradicts", "contradicts"),
		];
		const metrics = computeMetrics(record(items, answers));
		expect(group(metrics).accuracy.items).toBe(1);
		expect(metrics.holdout?.accuracy.accuracy.value).toBe(0);
		expect(computeMetrics(record(items.slice(0, 1), answers.slice(0, 3))).holdout).toBeNull();
	});
});

describe("routed-real", () => {
	test("is reported on its own and left out of the all rollup", () => {
		const items = [
			item("d", "needs-model", "yes"),
			item("r", "needs-model", "no", { source: "routed-real" }),
		];
		const answers = [
			...runs("d", "supports", "supports", "supports"),
			...runs("r", "contradicts", "contradicts", "contradicts"),
		];
		const metrics = computeMetrics(record(items, answers));
		expect(group(metrics).accuracy.items).toBe(1);
		expect(group(metrics, "all", "routed-real").accuracy.accuracy.value).toBe(1);
	});
});

/** Eight independent routed contrasts of one kind, answered k/k with a clear gap. */
function kept(n = 8, unitShare = 1): { items: Item[]; answers: Answer[]; pairs: Pair[] } {
	const items: Item[] = [];
	const answers: Answer[] = [];
	const pairs: Pair[] = [];
	for (let i = 0; i < n; i += 1) {
		items.push(item(`v${i}`, "needs-model", "yes"), item(`c${i}`, "exempt", "no"));
		const good = i < n * unitShare;
		answers.push(
			...runs(`v${i}`, ...(Array(3).fill(good ? "supports" : "contradicts") as Verdict[])).map(
				(a) => ({
					...a,
					problem: good ? 0.9 : 0.1,
				}),
			),
			...runs(`c${i}`, "contradicts", "contradicts", "contradicts").map((a) => ({
				...a,
				problem: 0.1,
			})),
		);
		pairs.push({ violation: `v${i}`, clean: `c${i}`, kind: "shallow-module" });
	}
	return { items, answers, pairs };
}

describe("shipGate", () => {
	const verdictOf = (metrics: ReturnType<typeof computeMetrics>, kind = "shallow-module") =>
		shipGate(metrics).find((row) => row.kind === kind);

	test("keeps a kind with eight independent contrasts that meet all three bars", () => {
		const { items, answers, pairs } = kept();
		const metrics = computeMetrics(record(items, answers, pairs));
		expect(verdictOf(metrics)?.verdict).toBe("keep");
		expect(verdictOf(metrics, "exception-density")?.verdict).toBe("insufficient-data");
		expect(SHIP_GATE.pairsRight).toBe(0.7);
	});

	test("is insufficient with four contrasts however good they look", () => {
		const { items, answers, pairs } = kept(4);
		const row = verdictOf(computeMetrics(record(items, answers, pairs)));
		expect(row?.verdict).toBe("insufficient-data");
		expect(row?.reasons.join(" ")).toContain("independent routed contrasts");
	});

	test("counts contrasts that share a unit once toward the eight", () => {
		const { items, answers, pairs } = kept(8);
		const shared = pairs.map((p, at) => (at % 2 === 1 ? { ...p, clean: `c${at - 1}` } : p));
		const row = verdictOf(computeMetrics(record(items, answers, shared)));
		expect(row?.verdict).toBe("insufficient-data");
	});

	test("never gives the Jev verdict to a claude-cli, triage-arm or preamble-on record", () => {
		const { items, answers, pairs } = kept();
		for (const extra of [
			{ juror: "claude-cli" },
			{ arm: "triage" as const },
			{ preamble: "on" as const },
		]) {
			const row = verdictOf(computeMetrics(record(items, answers, pairs, extra)));
			expect(row?.verdict).toBe("insufficient-data");
		}
	});

	test("is insufficient after a cap skip, a failure or an unanswered routed item", () => {
		const { items, answers, pairs } = kept();
		for (const extra of [
			{ spend: { ...SPEND, skippedByCap: 1 } },
			{ spend: { ...SPEND, failures: 1 } },
		]) {
			const row = verdictOf(computeMetrics(record(items, answers, pairs, extra)));
			expect(row?.verdict).toBe("insufficient-data");
		}
		const row = verdictOf(computeMetrics(record(items, answers.slice(1), pairs)));
		expect(row?.reasons.join(" ")).toContain("lack k answered runs");
	});

	test("excludes shape-confounded contrasts from the count", () => {
		const { items, answers, pairs } = kept();
		const marked = pairs.map((p, at) => (at < 2 ? { ...p, shapeConfounded: true } : p));
		expect(verdictOf(computeMetrics(record(items, answers, marked)))?.verdict).toBe(
			"insufficient-data",
		);
	});

	test("reverts a kind whose contrasts mostly point the wrong way", () => {
		const { items, answers, pairs } = kept(8, 0.5);
		const row = verdictOf(computeMetrics(record(items, answers, pairs)));
		expect(row?.verdict).toBe("revert");
		expect(row?.reasons.join(" ")).toContain("direction");
	});

	test("compares the preamble-off and preamble-on direction", () => {
		const { items, answers, pairs } = kept();
		const off = computeMetrics(record(items, answers, pairs));
		const worse = kept(8, 0.25);
		const on = computeMetrics(record(worse.items, worse.answers, worse.pairs, { preamble: "on" }));
		const row = preambleAgreement(off, on).find((a) => a.kind === "shallow-module");
		expect(row?.agree).toBe(false);
	});
});
