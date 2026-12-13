/**
 * Score shallow-module and exception-density on the devised corpus (research only; outside
 * `trellis audit`). Reports flagged-by-rule tables (S1, R1, R2, R2w, R3, R4); every finding is advisory.
 * Usage: bun scripts/aposd-devised-score.ts [corpus-dir]
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { aposdFindingsIn } from "../src/research/injection-detect.ts";

type Entry = { id: string; kind: string; file: string; label: string; unit: string };
type Finding = Awaited<ReturnType<typeof aposdFindingsIn>>[number];
type Row = { tp: number; fn: number; fp: number; tn: number; misses: string[] };
const KINDS: Record<string, string> = {
	"shallow-module": "aposd.shallow-module",
	"exception-density": "aposd.exception-density",
};

const first = process.argv[2];
const dir = resolve(first && !first.startsWith("--") ? first : "corpus/aposd-devised");
const entries = JSON.parse(readFileSync(join(dir, "labels.json"), "utf8")) as Entry[];
const findings = await aposdFindingsIn(dir);

/** Whether the findings flag the labelled unit (any finding for a module rule; the class for depth). */
function flagsUnit(e: Entry, hits: readonly Finding[]): boolean {
	if (e.kind === "exception-density") return hits.length > 0;
	return hits.some((f) => String(f.facts?.ownerKey ?? f.summary).includes(e.unit));
}

function tally(row: Row, e: Entry, hits: readonly Finding[]): void {
	const flagged = flagsUnit(e, hits);
	const other = e.kind === "shallow-module" && hits.length > 0 && !flagged;
	if (e.label === "positive" && flagged && !other) row.tp++;
	else if (e.label === "positive") {
		row.fn++;
		row.misses.push(`FN ${e.id}`);
	} else if (hits.length > 0) {
		row.fp++;
		row.misses.push(`FP ${e.id}`);
	} else row.tn++;
}

/** Findings of the entry's rule in its file, optionally only those where `rule` fired. */
function hitsFor(e: Entry, rule: string | null): Finding[] {
	const kind = KINDS[e.kind];
	return findings.filter(
		(f) =>
			f.kind === kind &&
			f.path.endsWith(e.file) &&
			(rule === null || (f.facts?.rules as string[] | undefined)?.includes(rule) === true),
	);
}

function report(label: string, rule: string | null, kind: string): void {
	const row: Row = { tp: 0, fn: 0, fp: 0, tn: 0, misses: [] };
	for (const e of entries.filter((entry) => entry.kind === kind)) tally(row, e, hitsFor(e, rule));
	const flagged = row.tp + row.fp;
	const p = flagged ? (row.tp / flagged).toFixed(2) : "n/a";
	const rec = row.tp + row.fn ? (row.tp / (row.tp + row.fn)).toFixed(2) : "n/a";
	console.log(
		`${label.padEnd(18)} flagged ${flagged} (TP ${row.tp} FP ${row.fp}) FN ${row.fn} TN ${row.tn} precision ${p} recall ${rec}`,
	);
	if (rule === null && row.misses.length > 0) console.log(`  ${row.misses.join(" ")}`);
}

// Every finding is advisory; the tables count what each rule flags, never a tier.
for (const [kind, rules] of [
	["shallow-module", ["S1"]],
	["exception-density", ["R1", "R2", "R2w", "R3", "R4"]],
] as const) {
	console.log(`== ${kind}`);
	report("any rule", null, kind);
	for (const rule of rules) report(`by rule ${rule}`, rule, kind);
}
