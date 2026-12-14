#!/usr/bin/env bun
/**
 * Rebuild only the old-pin and tip trees the history contrasts need (research only; outside
 * `trellis audit`). Reads every pin and tip from contrasts.json (`meta.pin`, `meta.tip`), clones
 * each repository blobless from github.com (survival fetcher, https only) and exports the exact
 * trees to --tree-root, which the harness reads as both --prepared-root and --latest-root.
 *   bun scripts/aposd-contrast-trees.ts --contrasts <contrasts.json> --tree-root <dir>
 *     [--clone-root <dir>] [--manifest <m.json>] [--extra-manifest <m.json>] [--plan-only]
 * Manifests default to the committed corpus/python-calibration manifests. Exit 1 on any failure.
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	buildTrees,
	parseContrasts,
	planTrees,
	repoInfos,
} from "../src/research/contrast-trees.ts";
import { defaultEnv, parseFlags } from "../src/research/harness-args.ts";
import { prepareWorkDir } from "../src/research/survival-fetch.ts";

async function main(): Promise<number> {
	const { values, bools } = parseFlags(process.argv.slice(2), {
		values: ["--contrasts", "--tree-root", "--clone-root", "--manifest", "--extra-manifest"],
		bools: ["--plan-only"],
	});
	const need = (name: string): string => {
		const value = values.get(name);
		if (value === undefined) throw new Error(`${name} is required`);
		return resolve(value);
	};
	const read = async (name: string, fallback: string) =>
		JSON.parse(
			await readFile(resolve(values.get(name) ?? join(defaultEnv().root, fallback)), "utf8"),
		) as unknown;
	const infos = repoInfos([
		await read("--manifest", "corpus/python-calibration/manifest.json"),
		await read("--extra-manifest", "corpus/python-calibration/survival-extra-manifest.json"),
	]);
	const contrasts = parseContrasts(await readFile(need("--contrasts"), "utf8"));
	const plan = planTrees(contrasts, infos);
	for (const id of plan.unresolved) console.error(`unresolved contrast ${id}`);
	for (const job of plan.jobs) console.error(`plan ${job.dest}/${job.scope} @ ${job.sha}`);
	if (bools.has("--plan-only")) return plan.unresolved.length === 0 ? 0 : 1;
	const built = await buildTrees(plan.jobs, infos, {
		cloneRoot: prepareWorkDir(values.get("--clone-root"), "contrast-clones"),
		treeRoot: prepareWorkDir(values.get("--tree-root"), "contrast-trees"),
	});
	for (const done of built.exported) console.error(`exported ${done}`);
	for (const f of built.failures) console.error(`${f.repo} ${f.step}: ${f.class} ${f.message}`);
	return built.failures.length === 0 && plan.unresolved.length === 0 ? 0 : 1;
}

try {
	process.exit(await main());
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
