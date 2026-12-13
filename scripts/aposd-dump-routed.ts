#!/usr/bin/env bun
/**
 * Dump the routed-band units for a blind jury (research only; outside `trellis audit`). Writes
 * `--out` (blind items: id, kind, question, masked packet text) and `--key-out` (id, repo, path,
 * line, kind, band; default `<out>.key.json`) for joining the jury's labels back. See
 * docs/research/aposd-evaluation/model-harness.md ("Routed real items").
 *   bun scripts/aposd-dump-routed.ts --prepared-root <dir> --out <file> [--manifest <file>]
 */
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { assertOutsideRepo, defaultEnv, parseFlags } from "../src/research/harness-args.ts";
import { dumpRouted } from "../src/research/harness-routed.ts";

try {
	const { values, bools } = parseFlags(process.argv.slice(2), {
		values: ["--prepared-root", "--out", "--key-out", "--manifest"],
		bools: ["--allow-in-repo"],
	});
	const need = (name: string): string => {
		const value = values.get(name);
		if (value === undefined) throw new Error(`${name} is required`);
		return resolve(value);
	};
	const root = defaultEnv().root;
	const out = need("--out");
	const keyOut = values.has("--key-out")
		? need("--key-out")
		: `${out.replace(/\.json$/, "")}.key.json`;
	const allow = bools.has("--allow-in-repo");
	assertOutsideRepo(out, root, allow);
	assertOutsideRepo(keyOut, root, allow);
	const manifest = resolve(
		root,
		values.get("--manifest") ?? "corpus/python-calibration/manifest.json",
	);
	const { blind, key } = await dumpRouted(need("--prepared-root"), manifest);
	await writeFile(out, `${JSON.stringify(blind, null, "\t")}\n`);
	await writeFile(keyOut, `${JSON.stringify(key, null, "\t")}\n`);
	console.error(`wrote ${blind.length} blind items to ${out} and the key to ${keyOut}`);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
