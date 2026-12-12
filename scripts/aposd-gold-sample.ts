#!/usr/bin/env bun
/**
 * Draw the APOSD gold-set label file from pinned python-calibration checkouts.
 *
 * Research only: reads checkouts, writes two JSON files, feeds nothing into scoring.
 * usage: aposd-gold-sample.ts --prepared-root <dir> --seed <text> --labels <out.json> --key <out.json> [--only id,id]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { repositoryCandidates } from "../src/research/gold-candidates.ts";
import { type GoldCandidate, sampleGoldSet } from "../src/research/gold-sampling.ts";

function argument(args: string[], name: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) < 0 || value === undefined) throw new Error(`missing ${name}`);
	return value;
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const prepared = resolve(argument(args, "--prepared-root"));
	const manifest = JSON.parse(
		readFileSync(resolve(import.meta.dir, "../corpus/python-calibration/manifest.json"), "utf8"),
	) as { repositories: Array<{ id: string; scopes: Array<{ path: string }> }> };
	const candidates: GoldCandidate[] = [];
	const only = args.includes("--only") ? argument(args, "--only").split(",") : null;
	for (const repo of manifest.repositories.filter((r) => only === null || only.includes(r.id))) {
		for (const scope of repo.scopes) {
			const root = resolve(prepared, repo.id, scope.path);
			const local = relative(resolve(prepared, repo.id), root);
			if (local.startsWith("..") || isAbsolute(local)) throw new Error(`${repo.id}: scope escapes`);
			candidates.push(...(await repositoryCandidates(repo.id, root, scope.path)));
		}
	}
	const { labels, key } = sampleGoldSet(candidates, {
		seed: argument(args, "--seed"),
		repositories: manifest.repositories.map((r) => r.id),
	});
	writeFileSync(argument(args, "--labels"), `${JSON.stringify(labels, null, "\t")}\n`);
	writeFileSync(argument(args, "--key"), `${JSON.stringify(key, null, "\t")}\n`);
	console.error(`wrote ${labels.items.length} items; shortfalls: ${key.shortfalls.length}`);
	for (const s of key.shortfalls) console.error(`  ${s.kind} ${s.stratum}: ${s.got}/${s.wanted}`);
}

await main();
