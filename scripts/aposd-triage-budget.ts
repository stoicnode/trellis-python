/**
 * Count the units triage routes to a model (and flags) over the pinned calibration repositories
 * (research only; not CI). Scopes and source classification come from the calibration manifest.
 * usage: aposd-triage-budget.ts [--prepared-root <dir, default /tmp/prep>] [--list]
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SourceConfig } from "../src/contract/index.ts";
import { triageRecordsIn } from "../src/research/aposd-triage.ts";
import {
	type BudgetRow,
	budgetRows,
	ROUTED_BUDGET,
	summarize,
} from "../src/research/aposd-triage-budget.ts";

type Manifest = {
	repositories: { id: string; scopes: { path: string; source?: SourceConfig }[] }[];
};

const args = process.argv.slice(2);
const at = args.indexOf("--prepared-root");
const prepared = resolve(at >= 0 ? (args[at + 1] ?? "/tmp/prep") : "/tmp/prep");
const manifest = JSON.parse(
	readFileSync(resolve(import.meta.dir, "../corpus/python-calibration/manifest.json"), "utf8"),
) as Manifest;

const rows: BudgetRow[] = [];
for (const repo of manifest.repositories)
	for (const scope of repo.scopes)
		rows.push(
			...budgetRows(
				repo.id,
				await triageRecordsIn(resolve(prepared, repo.id, scope.path), scope.source),
			),
		);

const summary = summarize(rows);
for (const [band, count] of [...summary.byBand].sort()) console.log(`${band}: ${count}`);
console.log(`routed shallow ${summary.routed.shallow}, density ${summary.routed.density}`);
console.log(`flagged shallow ${summary.flagged.shallow}, density ${summary.flagged.density}`);
console.log(
	`total routed ${summary.total} (budget ${ROUTED_BUDGET}): ${summary.withinBudget ? "within" : "OVER"}`,
);
if (args.includes("--list"))
	for (const row of rows)
		console.log(`${row.repository} ${row.kind} ${row.band} ${row.bands} ${row.path}`);
