/**
 * The Haiku stage of `trellis review`. Two kinds of request, both advisory:
 * - a **pair** request for each `ask-agent` co-change finding: the two files go in one
 *   request with the coupling evidence, and the question is whether one design decision
 *   is encoded in both (information leakage cannot be found from one file);
 * - a **sweep** request per module that has findings: four judgment categories.
 * Files are masked (`file-1`, `file-2`), every finding must quote its file and the quote
 * must verify (long enough, found exactly once), unverified quotes get one bounded refill
 * and are otherwise dropped and counted. A request that fails or is refused skips only
 * itself. Never changes an outcome, blocks, or touches the sloppiness index.
 */
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { HaikuClient, HaikuRawFinding } from "./client.ts";
import {
	filesBlock,
	HAIKU_LIMITS,
	HAIKU_MODEL,
	HAIKU_RUBRIC_VERSION,
	PAIR_SYSTEM,
	pairInstruction,
	refillInstruction,
	SWEEP_SYSTEM,
	sweepInstruction,
} from "./prompt.ts";
import { type HaikuFinding, verify } from "./verify.ts";

export interface HaikuPair {
	a: string;
	b: string;
	sharedCommits: number;
	degreePercent: number;
}

export interface HaikuPlan {
	pairs: readonly HaikuPair[];
	sweep: readonly string[];
	/** Modules with no finding, from the opt-in unflagged sweep. */
	unflagged?: readonly string[];
}

export type HaikuEvidence =
	| {
			state: "complete" | "incomplete";
			model: string;
			rubric: string;
			requests: number;
			findings: HaikuFinding[];
			unverifiedDropped: number;
			skipped: string[];
			usage: { inputTokens: number; outputTokens: number; cost: number; costEstimated: boolean };
			elapsedMs: number;
			reason?: string;
	  }
	| { state: "unavailable"; reason: string }
	| {
			state: "dry-run";
			model: string;
			rubric: string;
			requests: {
				kind: "pair" | "sweep" | "unflagged";
				files: string[];
				estimatedTokens: number;
			}[];
			skipped: string[];
	  };

export interface HaikuStageOptions {
	client?: HaikuClient;
	dryRun?: boolean;
}

/** USD upper bound for a reply whose cost OpenRouter did not report, so the spend cap always counts. */
function estimateCost(usage: { inputTokens: number; outputTokens: number }): number {
	const price = HAIKU_LIMITS.estimatePerMillion;
	return (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
}

export const estimateTokens = (text: string): number =>
	Math.ceil(text.length / HAIKU_LIMITS.charsPerToken);

interface Task {
	kind: "pair" | "sweep" | "unflagged";
	files: { name: string; path: string; source: string }[];
	system: string;
	instruction: string;
}

async function readInside(root: string, path: string): Promise<string | null> {
	const full = resolve(root, path);
	const rel = relative(root, full);
	if (!path.endsWith(".py") || isAbsolute(path) || rel.startsWith("..") || rel === "") return null;
	try {
		const real = await realpath(full);
		const back = relative(await realpath(root), real);
		if (back.startsWith("..") || isAbsolute(back)) return null;
		return await readFile(real, "utf8");
	} catch {
		return null;
	}
}

async function taskFor(
	root: string,
	kind: Task["kind"],
	paths: readonly string[],
	system: string,
	instruction: string,
	skipped: string[],
): Promise<Task | null> {
	const files: Task["files"] = [];
	for (const path of paths) {
		const source = await readInside(root, path);
		if (source === null) {
			skipped.push(`${paths.join(" + ")} (${path} is not a readable file inside the root)`);
			return null;
		}
		files.push({ name: `file-${files.length + 1}`, path, source });
	}
	const tokens = estimateTokens(files.map((f) => f.source).join(""));
	if (tokens > HAIKU_LIMITS.maxInputTokens) {
		skipped.push(`${paths.join(" + ")} (about ${tokens} tokens, over the 60k cap)`);
		return null;
	}
	return { kind, files, system, instruction };
}

async function buildTasks(root: string, plan: HaikuPlan, skipped: string[]): Promise<Task[]> {
	const tasks: Task[] = [];
	for (const pair of plan.pairs.slice(0, HAIKU_LIMITS.maxPairs)) {
		const task = await taskFor(
			root,
			"pair",
			[pair.a, pair.b],
			PAIR_SYSTEM,
			pairInstruction(pair.sharedCommits, pair.degreePercent),
			skipped,
		);
		if (task !== null) tasks.push(task);
	}
	for (const path of plan.sweep.slice(0, HAIKU_LIMITS.maxFiles)) {
		const task = await taskFor(root, "sweep", [path], SWEEP_SYSTEM, sweepInstruction(), skipped);
		if (task !== null) tasks.push(task);
	}
	for (const path of (plan.unflagged ?? []).slice(0, HAIKU_LIMITS.maxUnflagged)) {
		const task = await taskFor(
			root,
			"unflagged",
			[path],
			SWEEP_SYSTEM,
			sweepInstruction(),
			skipped,
		);
		if (task !== null) tasks.push(task);
	}
	for (const path of plan.sweep.slice(HAIKU_LIMITS.maxFiles))
		skipped.push(`${path} (over the ${HAIKU_LIMITS.maxFiles}-module limit)`);
	for (const pair of plan.pairs.slice(HAIKU_LIMITS.maxPairs))
		skipped.push(`${pair.a} + ${pair.b} (over the ${HAIKU_LIMITS.maxPairs}-pair limit)`);
	return tasks;
}

interface TaskResult {
	found: HaikuFinding[];
	dropped: number;
	usage: { inputTokens: number; outputTokens: number; cost: number; costEstimated: boolean };
	skipped?: string;
}

async function runTask(client: HaikuClient, task: Task): Promise<TaskResult> {
	const usage = { inputTokens: 0, outputTokens: 0, cost: 0, costEstimated: false };
	const files = new Map(task.files.map((f) => [f.name, { path: f.path, source: f.source }]));
	const block = filesBlock(task.files);
	const found: HaikuFinding[] = [];
	let instruction = task.instruction;
	let bad: HaikuRawFinding[] = [];
	for (let round = 0; round <= HAIKU_LIMITS.maxRefills; round += 1) {
		let reply: Awaited<ReturnType<HaikuClient["ask"]>>;
		try {
			reply = await client.ask({ system: task.system, files: block, instruction });
		} catch (error) {
			// A failed refill keeps what the first round already verified.
			if (round === 0) throw error;
			return { found, dropped: bad.length, usage, skipped: "refill request failed" };
		}
		usage.inputTokens += reply.usage.inputTokens;
		usage.outputTokens += reply.usage.outputTokens;
		if (reply.usage.cost === undefined) usage.costEstimated = true;
		usage.cost += reply.usage.cost ?? estimateCost(reply.usage);
		if (reply.skipped !== undefined)
			return { found, dropped: bad.length, usage, skipped: reply.skipped };
		const checked = verify(files, reply.findings);
		found.push(...checked.verified);
		bad = checked.rejected;
		if (bad.length === 0) break;
		instruction = `${task.instruction}\n\n${refillInstruction(bad)}`;
	}
	return { found, dropped: bad.length, usage };
}

export async function runHaikuStage(
	root: string,
	plan: HaikuPlan,
	options: HaikuStageOptions,
): Promise<HaikuEvidence> {
	const skipped: string[] = [];
	const tasks = await buildTasks(root, plan, skipped);
	if (options.dryRun === true)
		return {
			state: "dry-run",
			model: HAIKU_MODEL,
			rubric: HAIKU_RUBRIC_VERSION,
			requests: tasks.map((t) => ({
				kind: t.kind,
				files: t.files.map((f) => f.path),
				estimatedTokens: estimateTokens(t.files.map((f) => f.source).join("")),
			})),
			skipped,
		};
	if (options.client === undefined)
		return { state: "unavailable", reason: "OPENROUTER_API_KEY is not set" };
	const findings: HaikuFinding[] = [];
	const usage = { inputTokens: 0, outputTokens: 0, cost: 0, costEstimated: false };
	const started = performance.now();
	let dropped = 0;
	let failure: string | undefined;
	for (const task of tasks) {
		const label = task.files.map((f) => f.path).join(" + ");
		if (usage.cost > HAIKU_LIMITS.maxCostUsd) {
			skipped.push(`${label} (over the $${HAIKU_LIMITS.maxCostUsd} spend cap)`);
			continue;
		}
		try {
			const result = await runTask(options.client, task);
			findings.push(...result.found);
			dropped += result.dropped;
			usage.inputTokens += result.usage.inputTokens;
			usage.outputTokens += result.usage.outputTokens;
			usage.cost += result.usage.cost;
			usage.costEstimated ||= result.usage.costEstimated;
			if (result.skipped !== undefined) skipped.push(`${label} (${result.skipped})`);
		} catch (error) {
			failure ??= `${label}: ${error instanceof Error ? error.message : String(error)}`;
			skipped.push(`${label} (request failed)`);
		}
	}
	return {
		state: failure === undefined ? "complete" : "incomplete",
		model: HAIKU_MODEL,
		rubric: HAIKU_RUBRIC_VERSION,
		requests: tasks.length,
		findings,
		unverifiedDropped: dropped,
		skipped,
		usage,
		elapsedMs: Math.round(performance.now() - started),
		...(failure === undefined ? {} : { reason: failure }),
	};
}
