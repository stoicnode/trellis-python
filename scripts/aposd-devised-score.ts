/**
 * Triage the devised corpus (research only; outside `trellis audit`): per-file band (flag,
 * needs-model, exempt with reason) against the band the triage design expects, then flagged and
 * routed counts per label. Every flag is advisory. The expectations are not thresholds to tune to.
 * Usage: bun scripts/aposd-devised-score.ts [corpus-dir]
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	bandRows,
	type DevisedEntry,
	formatBandTable,
} from "../src/research/aposd-devised-bands.ts";
import { triageRecordsIn } from "../src/research/aposd-triage.ts";

const first = process.argv[2];
const dir = resolve(first && !first.startsWith("--") ? first : "corpus/aposd-devised");
const entries = JSON.parse(readFileSync(join(dir, "labels.json"), "utf8")) as DevisedEntry[];
const rows = bandRows(entries, await triageRecordsIn(dir));

for (const kind of ["shallow-module", "exception-density"]) {
	const mine = rows.filter((row) => row.kind === kind);
	console.log(`== ${kind}\n${formatBandTable(mine)}`);
	for (const label of ["positive", "negative"]) {
		const of = mine.filter((row) => row.label === label);
		const count = (prefix: string): number => of.filter((r) => r.actual.startsWith(prefix)).length;
		console.log(
			`${label}: ${of.length} files, flag ${count("flag")}, needs-model ${count("needs-model")}, exempt ${count("exempt")}`,
		);
	}
	console.log(`diverges: ${mine.filter((row) => !row.match).length} of ${mine.length}`);
}
