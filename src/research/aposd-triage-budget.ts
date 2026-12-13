/**
 * Model-routed counts per kind and band over scanned repositories (research only): the budget the
 * triage design caps at {@link ROUTED_BUDGET} items across the pinned repositories.
 */
import type { TriageScan } from "./aposd-triage.ts";

export const ROUTED_BUDGET = 40;

export type BudgetKind = "shallow" | "density";

export interface BudgetRow {
	repository: string;
	kind: BudgetKind;
	band: "flag" | "needs-model";
	/** Band identifiers joined with `+`, e.g. `M1+M3`. */
	bands: string;
	path: string;
}

/** One row per unit triage flagged or routed; exempt units are not counted. */
export function budgetRows(repository: string, scan: TriageScan): BudgetRow[] {
	const row = (
		kind: BudgetKind,
		path: string,
		triage: { band: string; bands: string[] },
	): BudgetRow[] =>
		triage.band === "flag" || triage.band === "needs-model"
			? [{ repository, kind, band: triage.band, bands: triage.bands.join("+"), path }]
			: [];
	return [
		...scan.shallow.flatMap((r) => row("shallow", r.path, r.triage)),
		...scan.density.flatMap((r) => row("density", r.path, r.triage)),
	];
}

export interface BudgetSummary {
	/** Count per `kind band-id` where a unit in several bands counts under each. */
	byBand: Map<string, number>;
	routed: Record<BudgetKind, number>;
	flagged: Record<BudgetKind, number>;
	total: number;
	withinBudget: boolean;
}

export function summarize(rows: readonly BudgetRow[]): BudgetSummary {
	const byBand = new Map<string, number>();
	const routed: Record<BudgetKind, number> = { shallow: 0, density: 0 };
	const flagged: Record<BudgetKind, number> = { shallow: 0, density: 0 };
	for (const row of rows) {
		(row.band === "flag" ? flagged : routed)[row.kind] += 1;
		for (const id of row.bands.split("+"))
			byBand.set(
				`${row.kind} ${row.band} ${id}`,
				(byBand.get(`${row.kind} ${row.band} ${id}`) ?? 0) + 1,
			);
	}
	const total = routed.shallow + routed.density;
	return { byBand, routed, flagged, total, withinBudget: total <= ROUTED_BUDGET };
}
