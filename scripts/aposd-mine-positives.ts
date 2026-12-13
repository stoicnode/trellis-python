#!/usr/bin/env bun
/**
 * Mine candidate positives for aposd.shallow-module and aposd.exception-density (research only).
 *
 * Reads pinned checkouts, writes a blinded label file and a key file; feeds nothing into scoring.
 * Reads only `holdoutRepositories` from the frozen key-v2.json.
 * usage: aposd-mine-positives.ts --prepared-root <dir> --seed <text> --labels <out.json> --key <out.json> [--holdout-from <key-v2.json>]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { type MineCandidate, mineScope, sampleMined } from "../src/research/gold-mining.ts";

function argument(args: string[], name: string, fallback?: string): string {
	const at = args.indexOf(name);
	const value = args[at + 1];
	if (at >= 0 && value !== undefined) return value;
	if (fallback !== undefined) return fallback;
	throw new Error(`missing ${name}`);
}

type Manifest = { repositories: Array<{ id: string; scopes: Array<{ path: string }> }> };

function holdoutOf(path: string): string[] {
	const parsed = JSON.parse(readFileSync(path, "utf8")) as { holdoutRepositories?: unknown };
	const value = parsed.holdoutRepositories;
	if (!Array.isArray(value) || !value.every((v) => typeof v === "string"))
		throw new Error("holdoutRepositories missing");
	return value as string[];
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const prepared = resolve(argument(args, "--prepared-root"));
	const manifest = JSON.parse(
		readFileSync(resolve(import.meta.dir, "../corpus/python-calibration/manifest.json"), "utf8"),
	) as Manifest;
	const holdout = holdoutOf(
		argument(
			args,
			"--holdout-from",
			resolve(import.meta.dir, "../docs/research/aposd-evaluation/data/key-v2.json"),
		),
	);
	const candidates: MineCandidate[] = [];
	for (const repo of manifest.repositories)
		for (const scope of repo.scopes) {
			const root = resolve(prepared, repo.id, scope.path);
			const local = relative(resolve(prepared, repo.id), root);
			if (local.startsWith("..") || isAbsolute(local)) throw new Error(`${repo.id}: scope escapes`);
			candidates.push(...(await mineScope(repo.id, root, scope.path)));
		}
	const { labels, key } = sampleMined(candidates, { seed: argument(args, "--seed"), holdout });
	writeFileSync(argument(args, "--labels"), `${JSON.stringify(labels, null, "\t")}\n`);
	writeFileSync(argument(args, "--key"), `${JSON.stringify(key, null, "\t")}\n`);
	const tally = new Map<string, number>();
	for (const item of key.items) {
		const k = `${item.kind} ${item.stratum} ${item.holdout ? "holdout" : "tuning"}`;
		tally.set(k, (tally.get(k) ?? 0) + 1);
	}
	console.error(`wrote ${labels.items.length} items; pool candidates ${candidates.length}`);
	for (const [k, n] of [...tally].sort()) console.error(`  ${k}: ${n}`);
	for (const s of key.shortfalls)
		console.error(`  shortfall ${s.kind} ${s.stratum}: ${s.got}/${s.wanted} (${s.note})`);
}

await main();
