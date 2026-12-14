#!/usr/bin/env bun
/**
 * Join the three blind jury files onto the contrast key (research only). A pair becomes a
 * contrast only if the jury majority says BEFORE yes and AFTER no; other outcomes are counted.
 * Writes code-free `contrasts.json` (re-located from checkouts later) and prints the counts.
 *   bun scripts/aposd-contrast-join.ts --key <key.json> --jury <opus.json,sonnet.json,haiku.json>
 *     --out <contrasts.json> [--holdout-repos a,b] [--allow-in-repo]
 * Each jury file is a map from blind id to yes, no or unsure; its file name (without `.json`)
 * names the juror (a leading `jury-` is dropped; exactly haiku, opus and sonnet).
 */
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { z } from "zod";
import { type Jury, joinJury } from "../src/research/contrast-join.ts";
import { juryMapSchema, keyRowSchema } from "../src/research/contrast-types.ts";
import { assertOutsideRepo, defaultEnv, parseFlags } from "../src/research/harness-args.ts";

try {
	const { values, bools } = parseFlags(process.argv.slice(2), {
		values: ["--key", "--jury", "--out", "--holdout-repos"],
		bools: ["--allow-in-repo"],
	});
	const need = (name: string): string => {
		const value = values.get(name);
		if (value === undefined) throw new Error(`${name} is required`);
		return value;
	};
	const out = resolve(need("--out"));
	assertOutsideRepo(out, defaultEnv().root, bools.has("--allow-in-repo"));
	const key = z
		.array(keyRowSchema)
		.parse(JSON.parse(await readFile(resolve(need("--key")), "utf8")));
	const jury: Record<string, Record<string, "yes" | "no" | "unsure">> = {};
	for (const file of need("--jury").split(","))
		jury[basename(file, ".json").replace(/^jury-/, "")] = juryMapSchema.parse(
			JSON.parse(await readFile(resolve(file), "utf8")),
		);
	const heldout = values.has("--holdout-repos")
		? new Set(need("--holdout-repos").split(",").filter(Boolean))
		: undefined;
	const joined = joinJury(key, jury as Jury, heldout);
	await writeFile(out, `${JSON.stringify(joined.contrasts, null, "\t")}\n`);
	console.error(JSON.stringify(joined.rows, null, 2));
	console.error(`wrote ${joined.contrasts.length} contrasts to ${out}`);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
