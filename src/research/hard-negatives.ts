/**
 * Triage check for the model-written hard negatives (research only). Each file must land in a
 * routed band (needs-model) for at least one unit and in no flag band: an item triage already
 * decides is not a hard negative for the model stage and is rejected.
 */
import type { TriageScan } from "./aposd-triage.ts";

export interface HardNegativeRow {
	file: string;
	/** `flag:S1`, `needs-model:M1+M3`, `exempt (reason)` per unit in the file. */
	units: string[];
	accepted: boolean;
	reason: string | null;
}

const describe = (
	owner: string,
	t: { band: string; bands: readonly string[]; reason: string | null },
) =>
	t.band === "exempt"
		? `${owner}: exempt (${t.reason ?? "unknown"})`
		: `${owner}: ${t.band}:${t.bands.join("+")}`;

/** One row per file in `files`, sorted; files with no triaged unit are rejected as unreachable. */
export function checkHardNegatives(scan: TriageScan, files: readonly string[]): HardNegativeRow[] {
	return [...files].sort().map((file) => {
		const shallow = scan.shallow.filter((r) => r.path === file);
		const density = scan.density.filter((r) => r.path === file);
		const triages = [
			...shallow.map((r) => ({ owner: r.className, t: r.triage })),
			...density.map((r) => ({ owner: "module", t: r.triage })),
		];
		const routed = triages.filter((x) => x.t.band === "needs-model").length;
		const flagged = triages.filter((x) => x.t.band === "flag").length;
		const reason =
			triages.length === 0
				? "no triaged unit in the file"
				: flagged > 0
					? "a unit is flagged by deterministic rules"
					: routed === 0
						? "no unit is routed to a model (all exempt)"
						: null;
		return {
			file,
			units: triages.map((x) => describe(x.owner, x.t)),
			accepted: reason === null,
			reason,
		};
	});
}

export function formatHardNegatives(rows: readonly HardNegativeRow[]): string {
	const lines = rows.map(
		(r) =>
			`${r.accepted ? "ok    " : "REJECT"} ${r.file}  ${r.units.join("; ")}${r.reason === null ? "" : `  <- ${r.reason}`}`,
	);
	const rejected = rows.filter((r) => !r.accepted).length;
	return [
		...lines,
		`${rows.length - rejected} routed, ${rejected} rejected of ${rows.length} files`,
	].join("\n");
}
