#!/usr/bin/env bun
/**
 * Score the current deterministic APOSD detectors against the frozen model-labelled gold set.
 * For every labelled item: is it flagged by the detectors as they are now? Reports per kind
 * precision, recall and F1 on the frozen sample, split into tuning and held-out repositories.
 * Research only; nothing here feeds scoring in `trellis audit`.
 * usage: aposd-gold-score.ts --prepared-root <dir> --frozen <labels.json> --key <key.json> --out <json> [--name <run>]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { repositoryCandidates } from "../src/research/gold-candidates.ts";
import { keyFileSchema, labelFileSchema } from "../src/research/gold-sampling.ts";
import { scoreAgainstFrozen } from "../src/research/gold-score.ts";

function argument(args: string[], name: string, fallback?: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) >= 0 && value !== undefined) return value;
	if (fallback !== undefined) return fallback;
	throw new Error(`missing ${name}`);
}

const args = process.argv.slice(2);
const prepared = resolve(argument(args, "--prepared-root"));
const frozen = labelFileSchema.parse(JSON.parse(readFileSync(argument(args, "--frozen"), "utf8")));
const key = keyFileSchema.parse(JSON.parse(readFileSync(argument(args, "--key"), "utf8")));
const manifest = JSON.parse(
	readFileSync(resolve(import.meta.dir, "../corpus/python-calibration/manifest.json"), "utf8"),
) as { repositories: Array<{ id: string; scopes: Array<{ path: string }> }> };
const flaggedNow = new Set<string>();
const candidateIds = new Set<string>();
let unlabelledFlags = 0;
const flagsByKind: Record<string, { total: number; unlabelled: number }> = {};
const labelled = new Set(key.items.map((i) => i.candidateId));
for (const repo of manifest.repositories)
	for (const scope of repo.scopes)
		for (const c of await repositoryCandidates(
			repo.id,
			resolve(prepared, repo.id, scope.path),
			scope.path,
		)) {
			candidateIds.add(c.id);
			if (!c.flagged) continue;
			const tally = flagsByKind[c.kind] ?? { total: 0, unlabelled: 0 };
			flagsByKind[c.kind] = tally;
			tally.total += 1;
			if (!labelled.has(c.id)) tally.unlabelled += 1;
			flaggedNow.add(c.id);
			if (!labelled.has(c.id)) unlabelledFlags += 1;
		}
const result = scoreAgainstFrozen(frozen, key, flaggedNow);
const byBlind = new Map(frozen.items.map((i) => [i.blindId, i]));
// Tuning repositories only: designers see these items; held-out items stay aggregate-only.
const tuneItems = key.items.flatMap((k) => {
	const item = byBlind.get(k.blindId);
	if (k.holdout || item === undefined || (item.label !== "yes" && item.label !== "no")) return [];
	return [
		{
			candidateId: k.candidateId,
			kind: k.kind,
			label: item.label,
			flaggedNow: flaggedNow.has(k.candidateId),
			path: item.path,
			startLine: item.startLine,
			excerpt: item.excerpt,
		},
	];
});
const report = {
	tuneItems,
	run: argument(args, "--name", "run"),
	unlabelledFlagsNow: unlabelledFlags,
	flagsByKind,
	...result,
};
writeFileSync(argument(args, "--out"), `${JSON.stringify(report, null, "\t")}\n`);
for (const k of result.kinds)
	console.error(
		`${k.kind.padEnd(30)} tune P=${k.tune.precision?.toFixed(2)} R=${k.tune.recall?.toFixed(2)} F1=${k.tune.f1?.toFixed(2)} | held P=${k.held.precision?.toFixed(2)} R=${k.held.recall?.toFixed(2)}`,
	);
