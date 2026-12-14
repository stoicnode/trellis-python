/**
 * Model-stage harness core (research only; never on an audit path, nothing here feeds scoring).
 * Items carry the band the real triage gave them and the masked packet the Jev stage would send;
 * a juror answers each item k times; the answers are recorded raw so every metric can be
 * recomputed offline ({@link replayRecord}). Live runs need a juror with a network or process
 * boundary; this module itself performs neither.
 */
import { z } from "zod";
import type { JevPacket, Span } from "../review/jev/packet.ts";

export const HARNESS_KINDS = ["shallow-module", "exception-density"] as const;
export type HarnessKind = (typeof HARNESS_KINDS)[number];
export type ItemSource =
	| "devised"
	| "real"
	| "routed-real"
	| "injected"
	| "extra"
	| "real-contrast";
export type Triage = "flag" | "needs-model" | "exempt";
export type Verdict = "supports" | "contradicts" | "uncertain";
export type Arm = "triage" | "force-all";
export type Preamble = "on" | "off";

/** What a packet shows of its unit: all of it, or only chosen spans (handlers, key methods). */
export type View = "whole" | "partial";

/** Everything about an item except its packets: what a record file keeps. */
export const itemMetaSchema = z.strictObject({
	id: z.string().min(1),
	kind: z.enum(HARNESS_KINDS),
	source: z.enum(["devised", "real", "routed-real", "injected", "extra", "real-contrast"]),
	label: z.enum(["yes", "no"]).nullable(),
	pairId: z.string().optional(),
	pairRole: z.enum(["violation", "clean"]).optional(),
	triage: z.enum(["flag", "needs-model", "exempt"]),
	/** Band identifiers (e.g. `M1+M3`) or the exemption reason. */
	band: z.string(),
	holdout: z.boolean().default(false),
	view: z.enum(["whole", "partial"]).default("whole"),
});
export type ItemMeta = z.infer<typeof itemMetaSchema>;

/** One item with the packets for each preamble setting (the preamble is part of packet identity). */
export interface Item extends ItemMeta {
	packets: Record<Preamble, JevPacket>;
	/** The spans the packets show (runtime only; never recorded). */
	spans?: Span[];
}

export interface Usage {
	inputTokens: number;
	outputTokens: number;
	cost: number;
}

export const answerSchema = z.strictObject({
	item: z.string(),
	run: z.number().int().positive(),
	verdict: z.enum(["supports", "contradicts", "uncertain"]),
	problem: z.number().min(0).max(1).optional(),
	evidence: z.number().min(0).max(1).optional(),
	/** True when the unit did not fit a packet: answered `uncertain` without a request. */
	truncated: z.boolean().optional(),
	/** The model name the endpoint or CLI reported, when it reported one. */
	reportedModel: z.string().optional(),
	usage: z.strictObject({
		inputTokens: z.number().nonnegative(),
		outputTokens: z.number().nonnegative(),
		cost: z.number().nonnegative(),
	}),
});
export type Answer = z.infer<typeof answerSchema>;

/** One failed ask: the error class only (never a message, which could carry a secret). */
export const failureSchema = z.strictObject({
	item: z.string(),
	run: z.number().int().positive(),
	error: z.string(),
});
export type Failure = z.infer<typeof failureSchema>;

/** A contrast: a violation unit and a clean unit meant to differ in the one thing under test. */
export const pairSchema = z.strictObject({
	violation: z.string(),
	clean: z.string(),
	kind: z.enum(HARNESS_KINDS),
	basis: z.string().optional(),
	/** The two packets show different shares of their units, so a difference may be shape. */
	shapeConfounded: z.boolean().optional(),
	/** Contrasts sharing a cluster (a repository and file) are one independent contrast. */
	cluster: z.string().optional(),
	/** Contrasts whose clean sides are one tip location (a repository and file) are not independent. */
	cleanCluster: z.string().optional(),
});
export type Pair = z.infer<typeof pairSchema>;

export const spendSchema = z.strictObject({
	/** Every request sent, client retries included. */
	requests: z.number().int().nonnegative(),
	failures: z.number().int().nonnegative(),
	inputTokens: z.number().nonnegative(),
	outputTokens: z.number().nonnegative(),
	/** Charged against the cap: per request the larger of reported cost and token estimate. */
	usd: z.number().nonnegative(),
	elapsedMs: z.number().nonnegative(),
	skippedByCap: z.number().int().nonnegative(),
});
export type Spend = z.infer<typeof spendSchema>;

export const RECORD_VERSION = 2;

export const recordSchema = z.strictObject({
	version: z.literal(RECORD_VERSION),
	rubric: z.string(),
	model: z.string(),
	juror: z.string(),
	arm: z.enum(["triage", "force-all"]),
	preamble: z.enum(["on", "off"]),
	runs: z.number().int().positive(),
	items: z.array(itemMetaSchema),
	pairs: z.array(pairSchema),
	answers: z.array(answerSchema),
	failures: z.array(failureSchema),
	/** Why the run stopped early on repeated identical failures, else null. */
	abort: z.string().nullable(),
	spend: spendSchema,
});
export type RunRecord = z.infer<typeof recordSchema>;

/** What a juror returns for one packet. */
export type Reply = Omit<Answer, "item" | "run"> & {
	/** Requests sent for this ask, retries included (default 1; 0 when none was needed). */
	attempts?: number;
};

/** A failed ask, carrying only an error class and the requests it used. */
export class AskFailure extends Error {
	constructor(
		readonly errorClass: string,
		readonly attempts = 1,
	) {
		super(errorClass);
		this.name = "AskFailure";
	}
}

/** The shared juror interface. A juror sees one packet, never the item or its label. */
export interface Juror {
	name: string;
	model: string;
	rubric: string;
	/** Answer one packet for one run; throwing counts a failed request. */
	ask(packet: JevPacket, run: number): Promise<Reply>;
	/** Worst-case USD of one request for this packet (0 for a flat-rate juror). */
	worstCaseUsd(packet: JevPacket): number;
	/** USD implied by reported token counts at assumed prices, for when no cost is reported. */
	estimateUsd?(usage: Usage): number;
}

/** The items an arm sends to the model: `triage` only the routed ones, `force-all` every one. */
export const askedBy = <T extends { triage: Triage }>(arm: Arm, items: readonly T[]): T[] =>
	arm === "force-all" ? [...items] : items.filter((item) => item.triage === "needs-model");

export const DEFAULT_MAX_CONSECUTIVE = 5;

export interface RunOptions {
	arm: Arm;
	preamble: Preamble;
	runs: number;
	maxUsd: number;
	pairs: readonly Pair[];
	now?: () => number;
	/** Stop after this many identical failures in a row (default 5). */
	maxConsecutive?: number;
	/** A partial record of the same run: its answers are kept and not asked again. */
	resume?: RunRecord;
	/** Called after every run and at the stop, with the record so far. */
	checkpoint?: (record: RunRecord) => Promise<void> | void;
}

const HINTS: Record<string, string> = {
	"http-401": "the credential was rejected (HTTP 401): check the API key",
	"http-403": "access was refused (HTTP 403): check the key and its permissions",
	"http-429": "the endpoint is rate limiting (HTTP 429): wait or lower the load",
	"rate-limit": "the service is rate limiting: wait or lower the load",
	"missing-binary": "the claude binary was not found on PATH",
	auth: "the claude CLI is not signed in or its login expired",
	timeout: "requests are timing out",
};

/** The error class of a thrown value: an {@link AskFailure}'s class, else the error name. */
export const errorClassOf = (error: unknown): string =>
	error instanceof AskFailure ? error.errorClass : error instanceof Error ? error.name : "unknown";

/** USD to charge for one answered ask: never less than the larger of cost and token estimate. */
function charged(juror: Juror, packet: JevPacket, reply: Reply, attempts: number): number {
	if (attempts === 0) return 0;
	const worst = juror.worstCaseUsd(packet);
	const estimate = juror.estimateUsd?.(reply.usage) ?? 0;
	const last = Math.max(reply.usage.cost, estimate);
	// A response that reports neither cost nor tokens is charged the worst case.
	return (last === 0 ? worst : last) + (attempts - 1) * worst;
}

export function assertResumable(
	prior: RunRecord,
	juror: Juror,
	options: RunOptions,
	items: readonly Item[],
): void {
	const same =
		prior.juror === juror.name &&
		prior.model === juror.model &&
		prior.rubric === juror.rubric &&
		prior.arm === options.arm &&
		prior.preamble === options.preamble &&
		prior.runs === options.runs &&
		prior.items.length === items.length &&
		prior.items.every((meta, at) => meta.id === items[at]?.id);
	if (!same)
		throw new Error("--resume: the record is not of this juror, arm, preamble, runs or items");
}

interface State {
	answers: Answer[];
	failures: Failure[];
	spend: Spend;
	abort: string | null;
	streak: { error: string; count: number };
}

/** Book one answered ask: the answer, the requests it used and what to charge for them. */
function bookAnswer(
	state: State,
	juror: Juror,
	item: Item,
	run: number,
	packet: JevPacket,
	got: Reply,
) {
	const { attempts: used, ...reply } = got;
	const attempts = used ?? (reply.truncated === true ? 0 : 1);
	state.answers.push({ item: item.id, run, ...reply });
	state.spend.requests += attempts;
	state.spend.inputTokens += reply.usage.inputTokens;
	state.spend.outputTokens += reply.usage.outputTokens;
	state.spend.usd += charged(juror, packet, reply, attempts);
	state.streak = { error: "", count: 0 };
}

/** Book one failed ask; a run of identical failures sets the abort message. */
function bookFailure(
	state: State,
	juror: Juror,
	where: { item: Item; run: number; packet: JevPacket },
	error: unknown,
	limit: number,
): void {
	const errorClass = errorClassOf(error);
	const attempts = error instanceof AskFailure ? error.attempts : 1;
	state.spend.requests += attempts;
	state.spend.failures += 1;
	// A failed request may still have been billed: charge its worst case.
	state.spend.usd += attempts * juror.worstCaseUsd(where.packet);
	state.failures.push({ item: where.item.id, run: where.run, error: errorClass });
	const count = state.streak.error === errorClass ? state.streak.count + 1 : 1;
	state.streak = { error: errorClass, count };
	if (count >= limit)
		state.abort = `aborted after ${limit} consecutive "${errorClass}" failures: ${HINTS[errorClass] ?? "see the failure class"}`;
}

interface Pass {
	state: State;
	juror: Juror;
	options: RunOptions;
	asked: readonly Item[];
	done: ReadonlySet<string>;
	limit: number;
}

/** One run over every asked item not yet answered; stops at the cap or an abort. */
async function runPass(pass: Pass, run: number): Promise<void> {
	const { state, juror, options, asked, done, limit } = pass;
	for (const [at, item] of asked.entries()) {
		if (done.has(`${item.id}\0${run}`)) continue;
		const packet = item.packets[options.preamble];
		if (state.spend.usd + juror.worstCaseUsd(packet) > options.maxUsd) {
			state.spend.skippedByCap = remaining(asked, done, run, at, options.runs);
			return;
		}
		await juror.ask(packet, run).then(
			(got) => bookAnswer(state, juror, item, run, packet, got),
			(error: unknown) => bookFailure(state, juror, { item, run, packet }, error, limit),
		);
		if (state.abort !== null) return;
	}
}

/**
 * Ask every item once per run, run 1..k over all items, so a stop leaves balanced partial data.
 * Stops before the request whose worst-case cost would take the charged spend past `maxUsd`, and
 * after `maxConsecutive` identical failures in a row (a bad key or a missing binary).
 */
export async function runHarness(
	items: readonly Item[],
	juror: Juror,
	options: RunOptions,
): Promise<RunRecord> {
	const now = options.now ?? (() => performance.now());
	const started = now();
	const asked = askedBy(options.arm, items);
	if (options.resume !== undefined) assertResumable(options.resume, juror, options, items);
	const before = options.resume?.spend;
	const state: State = {
		answers: [...(options.resume?.answers ?? [])],
		failures: [],
		spend: { ...(before ?? zeroSpend()), failures: 0, skippedByCap: 0 },
		abort: null,
		streak: { error: "", count: 0 },
	};
	const done = new Set(state.answers.map((a) => `${a.item}\0${a.run}`));
	const limit = options.maxConsecutive ?? DEFAULT_MAX_CONSECUTIVE;
	const snapshot = (): RunRecord => ({
		version: RECORD_VERSION,
		rubric: juror.rubric,
		model: juror.model,
		juror: juror.name,
		arm: options.arm,
		preamble: options.preamble,
		runs: options.runs,
		items: items.map(({ packets: _packets, spans: _spans, ...meta }) => meta),
		pairs: [...options.pairs],
		answers: [...state.answers],
		failures: [...state.failures],
		abort: state.abort,
		spend: { ...state.spend, elapsedMs: (before?.elapsedMs ?? 0) + Math.round(now() - started) },
	});
	const pass = { state, juror, options, asked, done, limit };
	for (let run = 1; run <= options.runs && !stopped(state); run += 1) {
		await runPass(pass, run);
		await options.checkpoint?.(snapshot());
	}
	const record = snapshot();
	await options.checkpoint?.(record);
	return record;
}

const stopped = (state: State): boolean => state.abort !== null || state.spend.skippedByCap > 0;

const zeroSpend = (): Spend => ({
	requests: 0,
	failures: 0,
	inputTokens: 0,
	outputTokens: 0,
	usd: 0,
	elapsedMs: 0,
	skippedByCap: 0,
});

/** Asks not yet answered from (`run`, `at`) onward: what a cap stop leaves undone. */
function remaining(
	asked: readonly Item[],
	done: ReadonlySet<string>,
	run: number,
	at: number,
	runs: number,
): number {
	let count = 0;
	for (let r = run; r <= runs; r += 1)
		for (const [i, item] of asked.entries())
			if ((r > run || i >= at) && !done.has(`${item.id}\0${r}`)) count += 1;
	return count;
}

/** Canonical text of a record: replaying a written record and writing it again is byte-equal. */
export const serializeRecord = (record: RunRecord): string =>
	`${JSON.stringify(recordSchema.parse(record), null, "\t")}\n`;

/** Parse a recorded file; a rubric other than `expectedRubric` is an error, never a silent mix. */
export function replayRecord(text: string, expectedRubric: string): RunRecord {
	const record = recordSchema.parse(JSON.parse(text));
	if (record.rubric !== expectedRubric)
		throw new Error(
			`record was made under rubric ${record.rubric}; this build asks ${expectedRubric}`,
		);
	return record;
}
