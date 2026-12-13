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
import { cacheKey, MAX_EXPLANATION, readCache, writeCache } from "./cache.ts";
import { type HaikuClient, HaikuError, type HaikuRawFinding } from "./client.ts";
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
			/** Requests answered from the cache (`--haiku-cache`), not sent. */
			cachedRequests: number;
			/** The model id(s) the provider reported running (an alias resolved), when it said. */
			resolvedModels: string[];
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

export type HaikuProvider = "openrouter" | "claude-cli";

export interface HaikuStageOptions {
	client?: HaikuClient;
	dryRun?: boolean;
	/** Directory of per-request results keyed by a hash of provider, model, rubric and request. */
	cacheDir?: string;
	provider?: HaikuProvider;
	/** The model the provider runs, shown in the evidence and part of the cache key. */
	model?: string;
	/** Stop sending after this many ms and list the remaining requests as skipped. */
	timeBudgetMs?: number;
	/** Clock in ms for the time budget; tests inject one. */
	now?: () => number;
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
	cached?: boolean;
	models: string[];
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
	const models = new Set<string>();
	let instruction = task.instruction;
	let bad: HaikuRawFinding[] = [];
	for (let round = 0; round <= HAIKU_LIMITS.maxRefills; round += 1) {
		let reply: Awaited<ReturnType<HaikuClient["ask"]>>;
		try {
			reply = await client.ask({ system: task.system, files: block, instruction });
		} catch (error) {
			// A failed refill keeps what the first round already verified.
			if (round === 0) throw error;
			return {
				found,
				dropped: bad.length,
				usage,
				models: [...models],
				skipped: "refill request failed",
			};
		}
		if (reply.model !== undefined) models.add(reply.model);
		usage.inputTokens += reply.usage.inputTokens;
		usage.outputTokens += reply.usage.outputTokens;
		if (reply.usage.cost === undefined) usage.costEstimated = true;
		usage.cost += reply.usage.cost ?? estimateCost(reply.usage);
		if (reply.skipped !== undefined)
			return { found, dropped: bad.length, usage, models: [...models], skipped: reply.skipped };
		const checked = verify(files, reply.findings);
		found.push(...checked.verified);
		bad = checked.rejected;
		if (bad.length === 0) break;
		instruction = `${task.instruction}\n\n${refillInstruction(bad)}`;
	}
	return { found, dropped: bad.length, usage, models: [...models] };
}

/** One task through the cache: a hit costs nothing; only a finished, unskipped result is stored. */
async function runCached(
	client: HaikuClient,
	task: Task,
	options: HaikuStageOptions,
	model: string,
): Promise<TaskResult> {
	const dir = options.cacheDir;
	if (dir === undefined) return runTask(client, task);
	const key = cacheKey({
		provider: options.provider ?? "openrouter",
		model,
		rubric: HAIKU_RUBRIC_VERSION,
		system: task.system,
		files: filesBlock(task.files),
		instruction: task.instruction,
	});
	const files = new Map(task.files.map((f) => [f.name, { path: f.path, source: f.source }]));
	const hit = await readCache(dir, key, files, task.kind);
	if (hit !== null)
		return {
			cached: true,
			found: hit.found,
			dropped: hit.dropped,
			models: hit.models,
			usage: { inputTokens: 0, outputTokens: 0, cost: 0, costEstimated: false },
		};
	const result = await runTask(client, task);
	// An explanation over the bound would read back as a miss, so such a result is not stored.
	if (
		result.skipped === undefined &&
		result.found.every((f) => f.explanation.length <= MAX_EXPLANATION)
	)
		await writeCache(
			dir,
			key,
			{ found: result.found, dropped: result.dropped, models: result.models },
			files,
		);
	return result;
}

interface Sent {
	findings: HaikuFinding[];
	dropped: number;
	usage: TaskResult["usage"];
	failure: string | undefined;
	cachedRequests: number;
	models: Set<string>;
}

function absorb(out: Sent, result: TaskResult, label: string, skipped: string[]): void {
	if (result.cached === true) out.cachedRequests += 1;
	out.findings.push(...result.found);
	out.dropped += result.dropped;
	for (const m of result.models) out.models.add(m);
	out.usage.inputTokens += result.usage.inputTokens;
	out.usage.outputTokens += result.usage.outputTokens;
	out.usage.cost += result.usage.cost;
	out.usage.costEstimated ||= result.usage.costEstimated;
	if (result.skipped !== undefined) skipped.push(`${label} (${result.skipped})`);
}

/** Why the next request must not be sent (and whether that makes the stage incomplete), if so. */
interface Held {
	note: string;
	failure?: string;
}

function holdBack(out: Sent, options: HaikuStageOptions, elapsedMs: number): Held | null {
	const budget = options.timeBudgetMs;
	if (budget !== undefined && elapsedMs > budget) {
		const minutes = Math.round((budget / 60_000) * 10) / 10;
		return {
			note: `not sent: over the ${minutes}-minute time budget`,
			failure: `time budget of ${minutes} minutes exceeded`,
		};
	}
	if (out.usage.cost > HAIKU_LIMITS.maxCostUsd)
		return { note: `over the $${HAIKU_LIMITS.maxCostUsd} spend cap` };
	return null;
}

/** Every task in order; a failed task skips only itself unless the provider is unusable. */
async function sendTasks(
	client: HaikuClient,
	tasks: readonly Task[],
	options: HaikuStageOptions,
	model: string,
	skipped: string[],
): Promise<Sent> {
	const out: Sent = {
		findings: [],
		dropped: 0,
		usage: { inputTokens: 0, outputTokens: 0, cost: 0, costEstimated: false },
		failure: undefined,
		cachedRequests: 0,
		models: new Set(),
	};
	const now = options.now ?? (() => performance.now());
	const started = now();
	let stopped = false;
	for (const task of tasks) {
		const label = task.files.map((f) => f.path).join(" + ");
		const held: Held | null = stopped
			? { note: "not sent: the provider is not usable" }
			: holdBack(out, options, now() - started);
		if (held !== null) {
			skipped.push(`${label} (${held.note})`);
			if (held.failure !== undefined) out.failure ??= held.failure;
			continue;
		}
		try {
			absorb(out, await runCached(client, task, options, model), label, skipped);
		} catch (error) {
			out.failure ??= `${label}: ${error instanceof Error ? error.message : String(error)}`;
			skipped.push(`${label} (request failed)`);
			stopped = error instanceof HaikuError && error.fatal;
		}
	}
	return out;
}

export async function runHaikuStage(
	root: string,
	plan: HaikuPlan,
	options: HaikuStageOptions,
): Promise<HaikuEvidence> {
	const skipped: string[] = [];
	const model = options.model ?? HAIKU_MODEL;
	const tasks = await buildTasks(root, plan, skipped);
	if (options.dryRun === true)
		return {
			state: "dry-run",
			model,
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
	const started = performance.now();
	const { findings, dropped, usage, failure, cachedRequests, models } = await sendTasks(
		options.client,
		tasks,
		options,
		model,
		skipped,
	);
	return {
		state: failure === undefined ? "complete" : "incomplete",
		model,
		rubric: HAIKU_RUBRIC_VERSION,
		requests: tasks.length,
		cachedRequests,
		resolvedModels: [...models].sort(),
		findings,
		unverifiedDropped: dropped,
		skipped,
		usage,
		elapsedMs: Math.round(performance.now() - started),
		...(failure === undefined ? {} : { reason: failure }),
	};
}
