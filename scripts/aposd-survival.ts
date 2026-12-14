#!/usr/bin/env bun
/**
 * Multi-window commit-history survival test (research only; outside `trellis audit`).
 * usage: aposd-survival.ts --manifest <manifest.json> [--extra-manifest <survival-extra-manifest.json>]
 *        --out <survival.md> [--clone-root <dir>] [--tree-root <dir>] [--seed <text>]
 *        [--only <id,id>] [--no-history] [--packets <design-fix-packets.jsonl>]
 *        [--tips <tips.json>] [--tips-out <tips.json>]
 * Every repository is fetched with `git clone --filter=blob:none --no-checkout` into the clone
 * root (an existing clone is fetched first); windows and the latest tree are exported with
 * `git archive`. Entries are validated (id, https github.com URL, commit hex, scope) and git runs
 * hardened (no prompts, https only, no hooks, timeouts). Without --clone-root/--tree-root the
 * work directories are fresh private temp directories; given ones must not exist or be yours.
 * --tips pins each repository's latest commit (a JSON object of repository id to commit hex) so
 * a re-run measures the same tips; --tips-out writes the latest commit each repository used.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { designPackets } from "../src/research/survival-design-report.ts";
import { commitSchema, prepareWorkDir, repoIdSchema } from "../src/research/survival-fetch.ts";
import {
	DEFAULT_WINDOWS,
	type DedupedWindow,
	type RepoSpec,
	type RunFailure,
	runRepoWindows,
} from "../src/research/survival-orchestrate.ts";
import { renderPooledSurvival } from "../src/research/survival-pooled-report.ts";
import type { RepoRun } from "../src/research/survival-run.ts";

function argument(args: string[], name: string, fallback?: string): string {
	const at = args.indexOf(name);
	const value = args[at + 1];
	if (at >= 0 && value !== undefined) return value;
	if (fallback !== undefined) return fallback;
	throw new Error(`missing ${name}`);
}

const tipsSchema = z.record(repoIdSchema, commitSchema);

type Entry = {
	id: string;
	remote?: string;
	url?: string;
	commit?: string;
	scopes: Array<{ path: string }>;
};
const read = (path: string): Entry[] =>
	(JSON.parse(readFileSync(resolve(path), "utf8")) as { repositories: Entry[] }).repositories;

function specs(args: string[]): RepoSpec[] {
	const build = (entries: Entry[], cohort: string): RepoSpec[] =>
		entries.map((e) => ({
			id: e.id,
			remote: e.remote ?? e.url ?? "",
			cohort,
			scopes: e.scopes.map((s) => s.path),
			pin: e.commit ?? null,
		}));
	const all = [
		...build(read(argument(args, "--manifest")), "manifest"),
		...(args.includes("--extra-manifest")
			? build(read(argument(args, "--extra-manifest")), "extra")
			: []),
	];
	const only = args.includes("--only") ? argument(args, "--only").split(",") : null;
	return only === null ? all : all.filter((s) => only.includes(s.id));
}

/** The latest commit each repository was measured at, as JSON (sorted, so a re-run diffs cleanly). */
function tipsUsed(runs: readonly RepoRun[]): string {
	const tips = new Map(runs.map((r) => [r.meta.repo, r.input.latestSha] as const));
	return `${JSON.stringify(Object.fromEntries([...tips].sort(([a], [b]) => a.localeCompare(b))), null, "\t")}\n`;
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const seed = argument(args, "--seed", "survival-1");
	const cloneRoot = prepareWorkDir(
		args.includes("--clone-root") ? argument(args, "--clone-root") : undefined,
		"survival-clones",
	);
	const treeRoot = prepareWorkDir(
		args.includes("--tree-root") ? argument(args, "--tree-root") : undefined,
		"survival-trees",
	);
	const tips = args.includes("--tips")
		? tipsSchema.parse(JSON.parse(readFileSync(resolve(argument(args, "--tips")), "utf8")))
		: undefined;
	const runs: RepoRun[] = [];
	const failures: RunFailure[] = [];
	const deduped: DedupedWindow[] = [];
	for (const spec of specs(args)) {
		const result = await runRepoWindows(spec, {
			seed,
			cloneRoot,
			treeRoot,
			windows: DEFAULT_WINDOWS,
			history: !args.includes("--no-history"),
			...(tips === undefined ? {} : { tips }),
		});
		runs.push(...result.runs);
		failures.push(...result.failures);
		deduped.push(...result.deduped);
		const cases = result.runs.map((r) => `${r.meta.window}=${r.matching.matched.length}`).join(" ");
		console.error(
			`${spec.id}: ${cases || "no runs"} ${result.failures.map((f) => f.class).join(",")}`,
		);
	}
	if (args.includes("--packets"))
		writeFileSync(resolve(argument(args, "--packets")), designPackets(runs));
	if (args.includes("--tips-out"))
		writeFileSync(resolve(argument(args, "--tips-out")), tipsUsed(runs));
	writeFileSync(
		resolve(argument(args, "--out")),
		renderPooledSurvival(runs, {
			seed,
			generated: new Date().toISOString().slice(0, 10),
			failures,
			deduped,
			tipsPinned: tips !== undefined,
		}),
	);
}

await main();
