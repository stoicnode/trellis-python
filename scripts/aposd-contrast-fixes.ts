#!/usr/bin/env bun
/**
 * Source B tooling (research only): work files for model-written minimal fixes of the real
 * jury-yes units, and the verifier that checks them. This script authors nothing; an author model
 * that is not Liquid or GLM (Claude Opus) edits each `<id>/work.py`.
 *   bun scripts/aposd-contrast-fixes.ts prepare --routed <routed-labels.json> --prepared-root <dir>
 *     --out <dir> [--manifest <manifest.json>] [--allow-in-repo]
 *   bun scripts/aposd-contrast-fixes.ts verify --dir <dir> [--candidates-out <file>]
 * `verify` checks parse, unchanged public names and that triage leaves the needs-model band (or
 * its band identifiers shrink); accepted fixes get an `after` tree and a contrast candidate, which
 * `aposd-contrast-dump.ts --fixes-candidates <file> --fixes-root <dir>` takes.
 */
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { prepareFixes, verifyFixes } from "../src/research/contrast-fixes.ts";
import { assertOutsideRepo, defaultEnv, parseFlags } from "../src/research/harness-args.ts";

try {
	const [command, ...rest] = process.argv.slice(2);
	const { values, bools } = parseFlags(rest, {
		values: ["--routed", "--prepared-root", "--out", "--manifest", "--dir", "--candidates-out"],
		bools: ["--allow-in-repo"],
	});
	const need = (name: string): string => {
		const value = values.get(name);
		if (value === undefined) throw new Error(`${name} is required`);
		return resolve(value);
	};
	const root = defaultEnv().root;
	const allow = bools.has("--allow-in-repo");
	if (command === "prepare") {
		assertOutsideRepo(need("--out"), root, allow);
		const prepared = await prepareFixes({
			routedPath: need("--routed"),
			preparedRoot: need("--prepared-root"),
			manifestPath: resolve(
				root,
				values.get("--manifest") ?? "corpus/python-calibration/manifest.json",
			),
			outDir: need("--out"),
		});
		console.error(
			`${prepared.tasks.length} work files in ${need("--out")} (${prepared.unlocatable} yes units not locatable, ${prepared.notYes} not yes)`,
		);
	} else if (command === "verify") {
		const { verdicts, candidates } = await verifyFixes(need("--dir"));
		for (const v of verdicts)
			console.error(`${v.id} ${v.accepted ? "accepted" : `rejected: ${v.reasons.join("; ")}`}`);
		const out = values.has("--candidates-out")
			? need("--candidates-out")
			: resolve(need("--dir"), "candidates.json");
		await writeFile(out, `${JSON.stringify(candidates, null, "\t")}\n`);
		console.error(
			`${candidates.length} of ${verdicts.length} fixes accepted; candidates in ${out}`,
		);
	} else throw new Error("usage: aposd-contrast-fixes.ts prepare|verify ...");
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
