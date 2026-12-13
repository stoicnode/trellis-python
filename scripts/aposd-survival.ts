#!/usr/bin/env bun
/**
 * Commit-history survival test over the pinned corpus (research only; outside `trellis audit`).
 * usage: aposd-survival.ts --prepared-root <dir> --latest-root <dir> --manifest <manifest.json>
 *        --out <survival.md> [--seed <text>] [--work-dir <dir>] [--no-history]
 * Latest checkouts: `git clone --depth 1 <manifest remote> <latest-root>/<id>` (sniffio and
 * sqlalchemy included). History is fetched into temp clones with `--shallow-since`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runGit } from "../src/audit/safe-git.ts";
import { triageRecordsIn } from "../src/research/aposd-triage.ts";
import { deepenClone } from "../src/research/survival-history.ts";
import { renderSurvival } from "../src/research/survival-report.ts";
import { evaluateRepo, type RepoRun, readPyTree } from "../src/research/survival-run.ts";

function argument(args: string[], name: string, fallback?: string): string {
	const at = args.indexOf(name);
	const value = args[at + 1];
	if (at >= 0 && value !== undefined) return value;
	if (fallback !== undefined) return fallback;
	throw new Error(`missing ${name}`);
}

type Manifest = {
	repositories: Array<{
		id: string;
		remote: string;
		commit: string;
		scopes: Array<{ path: string }>;
	}>;
};

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const prepared = resolve(argument(args, "--prepared-root"));
	const latest = resolve(argument(args, "--latest-root"));
	const manifest = JSON.parse(
		readFileSync(resolve(argument(args, "--manifest")), "utf8"),
	) as Manifest;
	const seed = argument(args, "--seed", "survival-1");
	const own = args.includes("--work-dir") ? null : mkdtempSync(join(tmpdir(), "survival-"));
	const workDir = own ?? resolve(argument(args, "--work-dir"));
	const runs: RepoRun[] = [];
	try {
		for (const repo of manifest.repositories)
			for (const scope of repo.scopes) {
				const sha = (await runGit(join(latest, repo.id), ["rev-parse", "HEAD"])).out.trim();
				const date = (
					await runGit(join(prepared, repo.id), ["show", "-s", "--format=%cI", repo.commit])
				).out.trim();
				const pinRoot = join(prepared, repo.id, scope.path);
				const run = await evaluateRepo(
					{
						id: repo.id,
						scope: scope.path,
						remote: repo.remote,
						pin: repo.commit,
						pinDate: date,
						latestSha: sha,
						pinTree: await readPyTree(pinRoot),
						latestTree: await readPyTree(join(latest, repo.id, scope.path)),
						scan: await triageRecordsIn(pinRoot),
					},
					{ seed, deepen: args.includes("--no-history") ? null : deepenClone, workDir },
				);
				console.error(`${repo.id}: ${run.excluded ?? `${run.matching.matched.length} cases`}`);
				runs.push(run);
			}
	} finally {
		if (own !== null) rmSync(own, { recursive: true, force: true });
	}
	writeFileSync(
		resolve(argument(args, "--out")),
		renderSurvival(runs, { seed, generated: new Date().toISOString().slice(0, 10) }),
	);
}

await main();
