#!/usr/bin/env bun
/**
 * Commit design-fix categoriser run (research only; outside `trellis audit`; no model, no network
 * except `git`). usage: aposd-commit-fix.ts [--manifest <manifest.json>] [--extra-manifest <m.json>]
 *        [--only <id,id>] [--window-months 24] [--sample 150] [--max-examine 150] [--seed <text>]
 *        [--actref <file.json|file.csv>] [--actref-only] [--packets <jsonl>] [--tips <tips.json>]
 *        [--clone-root <dir>] [--concurrency 3] [--out <commit-fix.md>]
 * Repositories default to the survival test's manifests; each is cloned blobless into the clone
 * root (an existing clone is fetched first). `--sample` is the number of keyword-matching
 * commits wanted over all repositories (split evenly per repository); the control arm draws a
 * matched control per case and the coverage-only structural arm up to the same quota.
 * `--actref-only` reads only the ActRef file: the survival repositories are not cloned or mined
 * and the report omits the keyword, control, structural and per-repository sections.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { commitPacketsJsonl } from "../src/research/commit-fix.ts";
import { readActRef } from "../src/research/commit-fix-actref.ts";
import { renderCommitFixReport } from "../src/research/commit-fix-report.ts";
import { reposOfManifest, runCommitFix } from "../src/research/commit-fix-run.ts";
import { commitSchema, prepareWorkDir, repoIdSchema } from "../src/research/survival-fetch.ts";

function argument(args: string[], name: string, fallback?: string): string {
	const at = args.indexOf(name);
	const value = args[at + 1];
	if (at >= 0 && value !== undefined) return value;
	if (fallback !== undefined) return fallback;
	throw new Error(`missing ${name}`);
}

const json = (path: string): unknown => JSON.parse(readFileSync(resolve(path), "utf8"));

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const only = args.includes("--only") ? argument(args, "--only").split(",") : null;
	const manifests = [
		argument(args, "--manifest", "corpus/python-calibration/manifest.json"),
		argument(args, "--extra-manifest", "corpus/python-calibration/survival-extra-manifest.json"),
	];
	const repos = manifests
		.flatMap((m) => reposOfManifest(json(m)))
		.filter((r) => only === null || only.includes(r.id));
	const actrefFile = args.includes("--actref") ? argument(args, "--actref") : null;
	const actrefOnly = args.includes("--actref-only");
	if (actrefOnly && actrefFile === null) throw new Error("--actref-only needs --actref <file>");
	const actref =
		actrefFile === null ? null : readActRef(readFileSync(resolve(actrefFile), "utf8"), actrefFile);
	const tips = args.includes("--tips")
		? z.record(repoIdSchema, commitSchema).parse(json(argument(args, "--tips")))
		: undefined;
	const seed = argument(args, "--seed", "commit-fix-1");
	const windowMonths = Number(argument(args, "--window-months", "24"));
	const result = await runCommitFix({
		seed,
		windowMonths,
		sample: Number(argument(args, "--sample", "150")),
		maxExamine: Number(argument(args, "--max-examine", "150")),
		cloneRoot: prepareWorkDir(
			args.includes("--clone-root") ? argument(args, "--clone-root") : undefined,
			"commit-fix-clones",
		),
		repos,
		...(tips === undefined ? {} : { tips }),
		...(actref === null ? {} : { actref: actref.entries }),
		actrefOnly,
		concurrency: Number(argument(args, "--concurrency", "3")),
		log: (line) => console.error(line),
	});
	if (args.includes("--packets"))
		writeFileSync(
			resolve(argument(args, "--packets")),
			commitPacketsJsonl(result.records.map((r) => r.fix)),
		);
	writeFileSync(
		resolve(argument(args, "--out", "docs/research/aposd-evaluation/commit-fix.md")),
		renderCommitFixReport(result.records, {
			...result.meta,
			seed,
			generated: new Date().toISOString().slice(0, 10),
			windowMonths,
			actref:
				actref === null || actrefFile === null
					? null
					: {
							file: actrefFile.split("/").pop() ?? actrefFile,
							entries: actref.entries.length,
							rejected: actref.rejected.length,
							ignored: actref.ignored,
							shaMismatch: actref.shaMismatch,
						},
		}),
	);
}

await main();
