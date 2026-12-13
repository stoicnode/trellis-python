#!/usr/bin/env bun
/**
 * Run triage over the model-written hard negatives and report the band per file (research only).
 * Files that triage does not route to a model are rejected (exit 1). Read-only.
 * Usage: bun scripts/aposd-hard-negatives-check.ts [dir]   (default corpus/aposd-hard-negatives)
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { triageRecordsIn } from "../src/research/aposd-triage.ts";
import { checkHardNegatives, formatHardNegatives } from "../src/research/hard-negatives.ts";

const dir = resolve(process.argv[2] ?? "corpus/aposd-hard-negatives");
if (!existsSync(dir)) {
	console.error(`${dir} does not exist yet`);
	process.exit(1);
}
const files = [...new Bun.Glob("**/*.py").scanSync({ cwd: dir, onlyFiles: true })];
const rows = checkHardNegatives(await triageRecordsIn(dir), files);
console.log(formatHardNegatives(rows));
process.exit(rows.some((row) => !row.accepted) ? 1 : 0);
