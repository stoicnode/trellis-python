#!/usr/bin/env bun
/**
 * Draw the APOSD gold-set label file from pinned python-calibration checkouts.
 *
 * Research only: reads checkouts, writes two JSON files, feeds nothing into scoring.
 * usage: aposd-gold-sample.ts --prepared-root <dir> --seed <text> --labels <out.json> --key <out.json> [--only id,id] [--expand-from <key.json> --kinds k,k --flagged N --unflagged M]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { repositoryCandidates } from "../src/research/gold-candidates.ts";
import {
	type GoldCandidate,
	type KeyFile,
	keyFileSchema,
	sampleGoldSet,
} from "../src/research/gold-sampling.ts";

function argument(args: string[], name: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) < 0 || value === undefined) throw new Error(`missing ${name}`);
	return value;
}

type Manifest = { repositories: Array<{ id: string; scopes: Array<{ path: string }> }> };

async function collect(
	args: string[],
	prepared: string,
	manifest: Manifest,
): Promise<GoldCandidate[]> {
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
	return candidates;
}

/** Expansion draws only new items from the tuning repositories; held-out stays untouched. */
function expansionPool(args: string[], candidates: GoldCandidate[], expandFrom: KeyFile) {
	const held = new Set(expandFrom.holdoutRepositories);
	const seen = new Set(expandFrom.items.map((i) => i.candidateId));
	const kinds = args.includes("--kinds") ? argument(args, "--kinds").split(",") : null;
	return {
		held,
		pool: candidates.filter(
			(c) =>
				!held.has(c.repository) && !seen.has(c.id) && (kinds === null || kinds.includes(c.kind)),
		),
	};
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const prepared = resolve(argument(args, "--prepared-root"));
	const manifest = JSON.parse(
		readFileSync(resolve(import.meta.dir, "../corpus/python-calibration/manifest.json"), "utf8"),
	) as Manifest;
	const candidates = await collect(args, prepared, manifest);
	const expandFrom = args.includes("--expand-from")
		? keyFileSchema.parse(JSON.parse(readFileSync(argument(args, "--expand-from"), "utf8")))
		: null;
	const { held, pool } = expandFrom
		? expansionPool(args, candidates, expandFrom)
		: { held: new Set<string>(), pool: candidates };
	const count = (name: string) => (args.includes(name) ? Number(argument(args, name)) : undefined);
	const { labels, key } = sampleGoldSet(pool, {
		seed: argument(args, "--seed"),
		repositories: manifest.repositories.map((r) => r.id).filter((id) => !held.has(id)),
		...(expandFrom ? { holdoutCount: 0 } : {}),
		...(count("--flagged") === undefined ? {} : { flaggedPerKind: count("--flagged") }),
		...(count("--unflagged") === undefined ? {} : { unflaggedPerKind: count("--unflagged") }),
	});
	writeFileSync(argument(args, "--labels"), `${JSON.stringify(labels, null, "\t")}\n`);
	writeFileSync(argument(args, "--key"), `${JSON.stringify(key, null, "\t")}\n`);
	console.error(`wrote ${labels.items.length} items; shortfalls: ${key.shortfalls.length}`);
	for (const s of key.shortfalls) console.error(`  ${s.kind} ${s.stratum}: ${s.got}/${s.wanted}`);
}

await main();
