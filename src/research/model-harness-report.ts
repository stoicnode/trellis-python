/** Markdown summary of a harness record and the dry-run plan (research only). */

import type { JevPacket } from "../review/jev/packet.ts";
import { type Arm, askedBy, type Item, type Pair, type Preamble } from "./model-harness.ts";
import type { Direction } from "./model-harness-direction.ts";
import { type Agreement, pct, SHIP_GATE, shipGate } from "./model-harness-gate.ts";
import type { Accuracy, Group, Metrics, Stability } from "./model-harness-metrics.ts";
import type { Rate } from "./model-harness-stats.ts";

const rateText = (r: Rate): string =>
	r.value === null
		? "n/a"
		: `${pct(r.value)} [${pct(r.interval.low)}-${pct(r.interval.high)}] n=${r.n}`;

const accuracyRow = (label: string, a: Accuracy): string =>
	`| ${label} | ${a.items} | ${rateText(a.accuracy)} | ${rateText(a.precision)} | ${rateText(a.recall)} | ${pct(a.unsure.value)} | ${a.noAnswer} | ${a.truncated} |`;

const ACCURACY_HEAD = [
	"| group | items | accuracy | precision | recall | unsure (uncertain + no answer) | no answer | truncated |",
	"| --- | --- | --- | --- | --- | --- | --- | --- |",
];

const STABILITY_HEAD = [
	"| group | items | k/k agreement | mean flip rate | mean SD of problem | left out: failed/skipped | truncated (uncertain) |",
	"| --- | --- | --- | --- | --- | --- | --- |",
];

const stabilityRow = (label: string, s: Stability): string =>
	`| ${label} | ${s.items} | ${rateText(s.unanimous)} | ${s.meanFlipRate === null ? "n/a" : s.meanFlipRate.toFixed(3)} | ${s.meanProblemSd === null ? "n/a" : s.meanProblemSd.toFixed(3)} | ${s.incomplete} | ${s.truncated} |`;

const DIRECTION_HEAD = [
	"| group | pairs | independent | right/wrong/tie | right share | sign test p | shape-confounded | unanswered |",
	"| --- | --- | --- | --- | --- | --- | --- | --- |",
];

const directionRow = (label: string, d: Direction): string =>
	`| ${label} | ${d.pairs} | ${d.independent} | ${d.right}/${d.wrong}/${d.tie} | ${rateText(d.rightShare)} | ${d.signTestP === null ? "n/a" : d.signTestP.toFixed(3)} | ${d.confounded} | ${d.unanswered} |`;

const name = (g: Group): string => `${g.kind} / ${g.source}`;

function endToEndLines(groups: readonly Group[]): string[] {
	return groups.flatMap((g) => [
		accuracyRow(`${name(g)}: deterministic only`, g.endToEnd.deterministicOnly),
		accuracyRow(`${name(g)}: model only`, g.endToEnd.modelOnly),
		accuracyRow(
			`${name(g)}: triage then model (${pct(g.endToEnd.decidedBy.deterministic)} decided deterministically)`,
			g.endToEnd.triageThenModel,
		),
	]);
}

/** Counts by class, as `class x n` text. */
const failureText = (failures: Record<string, number>): string =>
	Object.entries(failures)
		.sort(([x], [y]) => (x < y ? -1 : 1))
		.map(([name, n]) => `${name} x${n}`)
		.join(", ");

function headerLines(metrics: Metrics, header: string, notes: readonly string[]): string[] {
	const { spend, provenance } = metrics;
	const failed = failureText(metrics.failures);
	return [
		`# Model harness: ${header}`,
		"",
		`Juror ${provenance.juror}, model ${provenance.model}${metrics.reportedModels.length === 0 ? "" : ` (reported: ${metrics.reportedModels.join(", ")})`}, arm ${provenance.arm}, preamble ${provenance.preamble}, k=${provenance.runs}, rubric ${provenance.rubric}.`,
		`Answers: ${metrics.answered} over ${metrics.items} items. Requests ${spend.requests} (failed ${spend.failures}${failed === "" ? "" : `: ${failed}`}), tokens in ${spend.inputTokens} / out ${spend.outputTokens}, USD charged ${spend.usd.toFixed(4)}, elapsed ${(spend.elapsedMs / 1000).toFixed(1)}s, asks skipped by the spend cap ${spend.skippedByCap}.`,
		...(metrics.abort === null ? [] : ["", `**${metrics.abort}**`]),
		...notes.map((note) => `Note: ${note}`),
	];
}

const gateLine = (population: string) => (row: ReturnType<typeof shipGate>[number]) =>
	`- ${row.kind} (${population}): **${row.verdict}**${row.reasons.length === 0 ? "" : ` (${row.reasons.join("; ")})`}`;

/** A direction is on contrasts, not independent labelled pairs: see the doc for what each shows. */
export function markdownSummary(
	metrics: Metrics,
	header: string,
	notes: readonly string[] = [],
	agreement: readonly Agreement[] = [],
): string {
	const { groups } = metrics;
	const gate = shipGate(metrics);
	const realOnly = metrics.groups.some((g) => g.source === "real-contrast")
		? shipGate(metrics, "real-contrast")
		: [];
	const lines = [
		...headerLines(metrics, header, notes),
		"",
		"## Ship gate (computed, not applied)",
		`Jev stays for a kind only if, on routed items of a preamble-off force-all Jev record with no failure or cap stop and at least ${SHIP_GATE.minIndependentPairs} independent routed contrasts, direction is right on >= ${pct(SHIP_GATE.pairsRight)} (a right needs a mean problem gap of ${metrics.minDelta} or a verdict difference), stability >= ${pct(SHIP_GATE.unanimous)} at k/k and unsure <= ${pct(SHIP_GATE.unsure)}. Otherwise the ask-jev rows revert to non-blocking. Never the Jev verdict for a claude-cli or triage-arm record.`,
		"",
		...gate.map(gateLine("pooled")),
		...realOnly.map(gateLine("real-contrast only")),
		...agreement.map(
			(a) =>
				`- preamble check ${a.kind}: off ${pct(a.off)} vs on ${pct(a.on)} right: ${a.agree ? "agree" : "DISAGREE"}`,
		),
		"",
		"## Majority-of-k verdict versus labels (uncertain and no answer never count as correct)",
		...ACCURACY_HEAD,
		...groups.map((g) => accuracyRow(name(g), g.accuracy)),
		"",
		"## Stability (items answered in all k runs)",
		...STABILITY_HEAD,
		...groups.map((g) => stabilityRow(name(g), g.stability)),
		"",
		`## Contrast direction, preamble ${metrics.provenance.preamble} (violation minus clean; counted per independent contrast)`,
		...DIRECTION_HEAD,
		...groups.map((g) => directionRow(name(g), g.direction)),
		"",
		"## Routed items only (the ship-gate population)",
		...ACCURACY_HEAD,
		...groups.map((g) => accuracyRow(name(g), g.routed.accuracy)),
		"",
		...STABILITY_HEAD,
		...groups.map((g) => stabilityRow(name(g), g.routed.stability)),
		"",
		...DIRECTION_HEAD,
		...groups.map((g) => directionRow(name(g), g.routed.direction)),
		"",
		"## End to end (same items in every row; an item the model never answered is no answer)",
		...ACCURACY_HEAD,
		...endToEndLines(groups),
	];
	if (metrics.holdout !== null)
		lines.push(
			"",
			"## Held-out (aggregate only)",
			...ACCURACY_HEAD,
			accuracyRow("held-out", metrics.holdout.accuracy),
		);
	return `${lines.join("\n")}\n`;
}

export interface PlanRow {
	arm: Arm;
	preamble: Preamble;
	requests: number;
	worstCaseUsd: number;
}

/** Request counts and worst-case cost for every arm and preamble setting at `runs` runs. */
export function planRows(
	items: readonly Item[],
	runs: number,
	worstCaseUsd: (packet: JevPacket) => number,
): PlanRow[] {
	const rows: PlanRow[] = [];
	for (const arm of ["triage", "force-all"] as const)
		for (const preamble of ["on", "off"] as const) {
			const asked = askedBy(arm, items);
			rows.push({
				arm,
				preamble,
				requests: asked.length * runs,
				worstCaseUsd:
					asked.reduce((sum, item) => sum + worstCaseUsd(item.packets[preamble]), 0) * runs,
			});
		}
	return rows;
}

/** The dry-run text: item counts per band, per-item packet sizes, request counts and worst-case cost. */
export function dryRunText(
	items: readonly Item[],
	runs: number,
	worstCaseUsd: (packet: JevPacket) => number,
	showPackets: boolean,
	pairs: readonly Pair[] = [],
): string {
	const bands = new Map<string, number>();
	const listed = items.filter((item) => !item.holdout);
	for (const item of listed) {
		const key = `${item.source} / ${item.kind} / ${item.triage} ${item.band}`;
		bands.set(key, (bands.get(key) ?? 0) + 1);
	}
	const lines = [
		`items: ${items.length} (held-out, aggregate only: ${items.length - listed.length})`,
		"",
		"band counts:",
	];
	for (const [key, count] of [...bands].sort(([a], [b]) => (a < b ? -1 : 1)))
		lines.push(`  ${String(count).padStart(3)}  ${key}`);
	lines.push(
		"",
		`contrasts: ${pairs.length} (shape-confounded, left out of the gate: ${pairs.filter((p) => p.shapeConfounded === true).length})`,
		"",
		`packets (k=${runs}):`,
	);
	for (const item of listed) {
		const packet = item.packets.on;
		const chars = packet.record.excerpts.reduce((sum, e) => sum + e.text.length, 0);
		lines.push(
			`  ${item.id.padEnd(40)} ${item.triage.padEnd(12)} label=${item.label ?? "-"} ${
				item.pairRole ?? ""
			} excerpt=${chars} chars${packet.truncated ? " TRUNCATED" : ""}`,
		);
		if (showPackets)
			for (const e of packet.record.excerpts) lines.push(`--- ${e.file}`, e.text, "---");
	}
	lines.push("", "arms (requests = items asked x k; worst case is an upper bound):");
	for (const row of planRows(items, runs, worstCaseUsd))
		lines.push(
			`  ${row.arm.padEnd(9)} preamble ${row.preamble.padEnd(3)} requests ${String(row.requests).padStart(5)}  worst-case USD ${row.worstCaseUsd.toFixed(4)}`,
		);
	return `${lines.join("\n")}\n`;
}
