/**
 * Expected versus actual triage bands over the devised corpus (research only). The expectations
 * come from the triage design, not from the detector: a mismatch is a finding about the thresholds,
 * never something to tune away.
 */
import type { TriageScan } from "./aposd-triage.ts";

export interface DevisedEntry {
	id: string;
	kind: string;
	file: string;
	label: string;
	unit: string;
}

export interface BandRow {
	id: string;
	kind: string;
	label: string;
	expected: string;
	actual: string;
	match: boolean;
	/** Other classes in the file that triage did not exempt (false positives for the scoring unit). */
	extras: string[];
}

const range = (prefix: string, ids: readonly number[], band: string): [string, string][] =>
	ids.map((n) => [`${prefix}${String(n).padStart(2, "0")}`, band]);

/** Positives by design; every id not listed here is a negative and is expected to be exempt. */
export const EXPECTED_BANDS: ReadonlyMap<string, string> = new Map([
	...range("sm-p", [1, 2, 10, 11, 12, 14], "flag:S1"),
	...range("sm-p", [3, 4, 5, 6, 7, 8], "needs-model:M1"),
	...range("sm-p", [9, 17], "needs-model:M2"),
	...range("sm-p", [13, 15, 16], "needs-model:M3"),
	...range("ed-p", [1, 2, 3, 5, 11, 12, 14], "flag"),
	...range("ed-p", [7, 8, 9, 15], "needs-model:N1"),
	...range("ed-p", [4, 10], "needs-model:N3"),
	...range("ed-p", [13], "needs-model:N4"),
	...range("ed-p", [6], "exempt"),
]);

interface Described {
	band: string;
	bands: readonly string[];
	reason: string | null;
}

function describe(record: Described | undefined, missing: string): string {
	if (record === undefined) return `exempt (${missing})`;
	if (record.band === "exempt") return `exempt (${record.reason ?? "unknown"})`;
	return `${record.band}:${record.bands.join("+")}`;
}

/** Whether the actual band satisfies the expectation (`flag` alone accepts any flag band). */
export function bandMatches(expected: string, actual: string): boolean {
	if (expected === "exempt") return actual.startsWith("exempt");
	const [band, id] = expected.split(":");
	const [got, ids] = actual.split(":");
	return got === band && (id === undefined || (ids ?? "").split("+").includes(id));
}

export function bandRows(entries: readonly DevisedEntry[], scan: TriageScan): BandRow[] {
	return entries.map((entry) => {
		const expected = EXPECTED_BANDS.get(entry.id) ?? "exempt";
		const shallow = entry.kind === "shallow-module";
		const mine = (path: string): boolean => path.endsWith(entry.file);
		const record = shallow
			? scan.shallow.find((r) => mine(r.path) && r.className === entry.unit)
			: scan.density.find((r) => mine(r.path));
		const actual = describe(record?.triage, shallow ? "ineligible" : "no record");
		const extras = shallow
			? scan.shallow
					.filter((r) => mine(r.path) && r.className !== entry.unit && r.triage.band !== "exempt")
					.map((r) => `${r.className}:${r.triage.band}`)
			: [];
		return {
			id: entry.id,
			kind: entry.kind,
			label: entry.label,
			expected,
			actual,
			match: bandMatches(expected, actual) && extras.length === 0,
			extras,
		};
	});
}

export function formatBandTable(rows: readonly BandRow[]): string {
	const head = "id        label     expected           actual                         match";
	const lines = rows.map(
		(row) =>
			`${row.id.padEnd(9)} ${row.label.padEnd(9)} ${row.expected.padEnd(18)} ${row.actual.padEnd(30)} ${
				row.match ? "ok" : "DIVERGES"
			}${row.extras.length > 0 ? ` (extra: ${row.extras.join(", ")})` : ""}`,
	);
	return [head, ...lines].join("\n");
}
