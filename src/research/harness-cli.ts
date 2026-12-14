/**
 * Command line of the model harness (research only; see scripts/aposd-model-harness.ts and
 * docs/research/aposd-evaluation/model-harness.md). Writes the report to `out`, progress to
 * `log`; never prints a key. Network and process access are injected so tests touch neither.
 */
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { loadContrasts } from "./contrast-items.ts";
import {
	assertOutsideRepo,
	defaultEnv,
	type HarnessArgs,
	type HarnessEnv,
	parseArgs,
} from "./harness-args.ts";
import { type Loaded, loadDevised, noSkips } from "./harness-items.ts";
import { loadInjected } from "./harness-items-injected.ts";
import { loadReal } from "./harness-items-real.ts";
import { claudeCliJuror, jevJuror, jevWorstCaseUsd, rubricOf } from "./harness-jurors.ts";
import { loadRoutedReal } from "./harness-routed.ts";
import {
	type Juror,
	type RunRecord,
	replayRecord,
	runHarness,
	serializeRecord,
} from "./model-harness.ts";
import { preambleAgreement } from "./model-harness-gate.ts";
import { computeMetrics, type Metrics } from "./model-harness-metrics.ts";
import { dryRunText, markdownSummary } from "./model-harness-report.ts";

function need(value: string | undefined, name: string, source: string): string {
	if (value === undefined) throw new Error(`--source ${source} needs ${name}`);
	return resolve(value);
}

async function loadItems(args: HarnessArgs, env: HarnessEnv): Promise<Loaded> {
	const loaded: Loaded = { items: [], pairs: [], skipped: noSkips() };
	const add = (part: Loaded): void => {
		loaded.items.push(...part.items);
		loaded.pairs.push(...part.pairs);
		loaded.skipped.unsure += part.skipped.unsure;
		loaded.skipped.unlocatable += part.skipped.unlocatable;
	};
	const manifestPath = resolve(
		env.root,
		args.manifest ?? "corpus/python-calibration/manifest.json",
	);
	if (args.source.includes("devised"))
		add(await loadDevised(resolve(env.root, args.corpus ?? "corpus/aposd-devised")));
	if (args.source.includes("injected"))
		add(
			await loadInjected(
				resolve(env.root, args.fixtures ?? "corpus/aposd-injection-fixtures"),
				args.seeds,
			),
		);
	if (args.source.includes("real"))
		add(
			await loadReal({
				labelsPath: need(args.labels, "--labels", "real"),
				keyPath: need(args.key, "--key", "real"),
				preparedRoot: need(args.preparedRoot, "--prepared-root", "real"),
				manifestPath,
				includeHoldout: args.includeHoldout,
			}),
		);
	if (args.source.includes("routed-real"))
		add(
			await loadRoutedReal({
				routedPath: need(args.routed, "--routed", "routed-real"),
				preparedRoot: need(args.preparedRoot, "--prepared-root", "routed-real"),
				manifestPath,
			}),
		);
	if (args.source.includes("real-contrast"))
		add(
			await loadContrasts(need(args.contrasts, "--contrasts", "real-contrast"), {
				...(args.preparedRoot === undefined ? {} : { preparedRoot: resolve(args.preparedRoot) }),
				...(args.latestRoot === undefined ? {} : { latestRoot: resolve(args.latestRoot) }),
				...(args.fixesRoot === undefined ? {} : { fixesRoot: resolve(args.fixesRoot) }),
			}),
		);
	return loaded;
}

function makeJuror(args: HarnessArgs, env: HarnessEnv): Juror {
	if (args.juror === "claude-cli")
		return claudeCliJuror({
			model: args.model,
			...(env.runProcess === undefined ? {} : { run: env.runProcess }),
			...(env.sleep === undefined ? {} : { sleep: env.sleep }),
		});
	const apiKey = env.env.OPENROUTER_API_KEY;
	if (apiKey === undefined || apiKey === "") throw new Error("OPENROUTER_API_KEY is not set");
	return jevJuror({
		apiKey,
		prices: { input: args.priceIn, output: args.priceOut },
		...(env.fetch === undefined ? {} : { fetch: env.fetch }),
	});
}

const jsonOf = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

async function writeJson(path: string, text: string, args: HarnessArgs, env: HarnessEnv) {
	assertOutsideRepo(path, env.root, args.allowInRepo);
	await writeFile(resolve(path), text);
}

/** Records named by `--replay a.json[,b.json]`; an off and an on record are also compared. */
async function replay(args: HarnessArgs, paths: readonly string[], env: HarnessEnv): Promise<void> {
	const all: Metrics[] = [];
	for (const path of paths) {
		const text = await readFile(resolve(path), "utf8");
		const { juror } = z.looseObject({ juror: z.string() }).parse(JSON.parse(text));
		all.push(computeMetrics(replayRecord(text, rubricOf(juror)), args.minDelta));
	}
	const off = all.find((m) => m.provenance.preamble === "off");
	const on = all.find((m) => m.provenance.preamble === "on");
	const agreement = all.length === 2 && off && on ? preambleAgreement(off, on) : [];
	for (const [at, m] of all.entries())
		env.out(markdownSummary(m, `replay of ${paths[at]}`, [], agreement));
	if (args.json !== undefined)
		await writeJson(args.json, jsonOf(all.length === 1 ? all[0] : all), args, env);
}

/** Write the record whole beside its target and rename, so a stop leaves a readable file. */
async function checkpointTo(path: string, record: RunRecord): Promise<void> {
	const target = resolve(path);
	await writeFile(`${target}.tmp`, serializeRecord(record));
	await rename(`${target}.tmp`, target);
}

async function resumeFrom(args: HarnessArgs, juror: Juror): Promise<RunRecord | undefined> {
	if (!args.resume) return undefined;
	if (args.record === undefined) throw new Error("--resume needs --record");
	const text = await readFile(resolve(args.record), "utf8").catch(() => null);
	return text === null ? undefined : replayRecord(text, juror.rubric);
}

function notesOf(loaded: Loaded, args: HarnessArgs): string[] {
	const { unsure, unlocatable } = loaded.skipped;
	const notes: string[] = [];
	if (unsure > 0 || unlocatable > 0)
		notes.push(
			`left out: ${unsure} labelled unsure, ${unlocatable} unlocatable in the prepared sources`,
		);
	if (args.source.includes("real-contrast"))
		notes.push(
			"real-contrast pairs are model-labelled by a blind jury (never gold); read them beside the injected pairs, not instead of them",
		);
	if (args.source.includes("routed-real"))
		notes.push("routed-real is reported on its own rows and is not part of the `all` rollups");
	return notes;
}

/** Run the harness CLI; resolves when done, throws on a usage, loading or abort error. */
export async function main(argv: string[], env: HarnessEnv = defaultEnv()): Promise<void> {
	const args = parseArgs(argv);
	if (args.replay !== undefined) return replay(args, args.replay, env);
	if (args.record !== undefined) assertOutsideRepo(args.record, env.root, args.allowInRepo);
	if (args.json !== undefined) assertOutsideRepo(args.json, env.root, args.allowInRepo);
	const loaded = await loadItems(args, env);
	const prices = { input: args.priceIn, output: args.priceOut };
	if (args.dryRun) {
		env.out(
			dryRunText(
				loaded.items,
				args.runs,
				(packet) => jevWorstCaseUsd(packet, prices),
				args.showPackets,
				loaded.pairs,
			),
		);
		return;
	}
	const juror = makeJuror(args, env);
	const { arm, preamble, runs } = args;
	env.log(
		`asking ${juror.name} (${juror.model}): ${loaded.items.length} items, k=${runs}, arm ${arm}`,
	);
	const resume = await resumeFrom(args, juror);
	const record = await runHarness(loaded.items, juror, {
		arm,
		preamble,
		runs,
		maxUsd: args.maxUsd,
		pairs: loaded.pairs,
		maxConsecutive: args.maxConsecutive,
		...(args.record === undefined
			? {}
			: { checkpoint: (partial: RunRecord) => checkpointTo(args.record ?? "", partial) }),
		...(resume === undefined ? {} : { resume }),
	});
	const metrics = computeMetrics(record, args.minDelta);
	if (args.json !== undefined) await writeJson(args.json, jsonOf(metrics), args, env);
	env.out(
		markdownSummary(
			metrics,
			`${juror.name} ${juror.model}, arm ${arm}, preamble ${preamble}, k=${runs}`,
			notesOf(loaded, args),
		),
	);
	if (record.abort !== null) throw new Error(record.abort);
}
