#!/usr/bin/env bun
/**
 * Dump the real routed contrasts for a blind jury (research only; outside `trellis audit`).
 * Source A (history) is built through the survival fetcher; Source B (model-written fixes) comes
 * from `aposd-contrast-fixes.ts verify` via --fixes-candidates. Writes --out (blind items: id,
 * kind, question, excerpt; both sides of every pair as separate shuffled items), --key-out (id to
 * pair, side, source, repo, path, kind) and --counts-out. See contrasts.md.
 *   bun scripts/aposd-contrast-dump.ts --manifest <m.json> [--extra-manifest <m.json>]
 *     --clone-root <dir> --tree-root <dir> --out <blind.json> --key-out <key.json>
 *     [--fixes-candidates <candidates.json> --fixes-root <dir>] [--holdout-repos a,b]
 *     [--seed <text>] [--only <id,id>] [--counts-out <file>] [--allow-in-repo] [--partial-note]
 * `--partial-note` (default off; the first jury ran without it) prefixes a partial excerpt with
 * the "Showing N of M ..." sentence Jev's packets carry. Every contrast, fixes included, is tagged
 * held-out by its violation repository.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { collectCandidates } from "../src/research/contrast-collect.ts";
import { candidateCounts, dumpContrasts, tagHeldout } from "../src/research/contrast-dump.ts";
import { type Contrast, contrastSchema } from "../src/research/contrast-types.ts";
import { assertOutsideRepo, defaultEnv, parseFlags } from "../src/research/harness-args.ts";
import { prepareWorkDir } from "../src/research/survival-fetch.ts";
import {
	DEFAULT_WINDOWS,
	type RepoSpec,
	runRepoWindows,
} from "../src/research/survival-orchestrate.ts";
import type { RepoRun } from "../src/research/survival-run.ts";

const entriesSchema = z.object({
	repositories: z.array(
		z.object({
			id: z.string(),
			remote: z.string().optional(),
			url: z.string().optional(),
			commit: z.string().optional(),
			scopes: z.array(z.object({ path: z.string() })),
		}),
	),
});

async function specsOf(path: string, cohort: string): Promise<RepoSpec[]> {
	const parsed = entriesSchema.parse(JSON.parse(await readFile(resolve(path), "utf8")));
	return parsed.repositories.map((e) => ({
		id: e.id,
		remote: e.remote ?? e.url ?? "",
		cohort,
		scopes: e.scopes.map((s) => s.path),
		pin: e.commit ?? null,
	}));
}

async function main(): Promise<void> {
	const { values, bools } = parseFlags(process.argv.slice(2), {
		values: [
			"--manifest",
			"--extra-manifest",
			"--clone-root",
			"--tree-root",
			"--out",
			"--key-out",
			"--counts-out",
			"--fixes-candidates",
			"--fixes-root",
			"--holdout-repos",
			"--seed",
			"--only",
		],
		bools: ["--allow-in-repo", "--partial-note"],
	});
	const need = (name: string): string => {
		const value = values.get(name);
		if (value === undefined) throw new Error(`${name} is required`);
		return resolve(value);
	};
	const root = defaultEnv().root;
	const outputs = ["--out", "--key-out"].map(need);
	if (values.has("--counts-out")) outputs.push(need("--counts-out"));
	for (const path of outputs) assertOutsideRepo(path, root, bools.has("--allow-in-repo"));
	const seed = values.get("--seed") ?? "contrast-1";
	const cloneRoot = prepareWorkDir(values.get("--clone-root"), "contrast-clones");
	const treeRoot = prepareWorkDir(values.get("--tree-root"), "contrast-trees");
	const only = values.get("--only")?.split(",");
	const specs = [
		...(await specsOf(need("--manifest"), "manifest")),
		...(values.has("--extra-manifest") ? await specsOf(need("--extra-manifest"), "extra") : []),
	].filter((s) => only === undefined || only.includes(s.id));
	const runs: RepoRun[] = [];
	for (const spec of specs) {
		const result = await runRepoWindows(spec, {
			seed: "survival-1",
			cloneRoot,
			treeRoot,
			windows: DEFAULT_WINDOWS,
			history: true,
		});
		runs.push(...result.runs);
		console.error(
			`${spec.id}: ${result.runs.length} runs${result.failures.map((f) => ` ${f.step}:${f.class}`).join("")}`,
		);
	}
	const heldout = new Set((values.get("--holdout-repos") ?? "").split(",").filter(Boolean));
	const collected = await collectCandidates(runs, { treeRoot, cloneRoot, heldout });
	const gathered: Contrast[] = collected.candidates.map((c) => c.contrast);
	if (values.has("--fixes-candidates"))
		gathered.push(
			...z
				.array(contrastSchema)
				.parse(JSON.parse(await readFile(need("--fixes-candidates"), "utf8"))),
		);
	const contrasts = tagHeldout(gathered, heldout);
	const dump = await dumpContrasts(
		contrasts,
		{
			preparedRoot: treeRoot,
			latestRoot: treeRoot,
			...(values.has("--fixes-root") ? { fixesRoot: need("--fixes-root") } : {}),
		},
		seed,
		{ partialNote: bools.has("--partial-note") },
	);
	const json = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	await writeFile(need("--out"), json(dump.blind));
	await writeFile(need("--key-out"), json(dump.key));
	const counts = {
		candidates: candidateCounts(contrasts),
		candidatesBeforeDedup: collected.before,
		skips: collected.skips,
		unlocatable: dump.unlocatable.length,
		blindItems: dump.blind.length,
	};
	if (values.has("--counts-out")) await writeFile(need("--counts-out"), json(counts));
	console.error(JSON.stringify(counts, null, 2));
}

try {
	await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
