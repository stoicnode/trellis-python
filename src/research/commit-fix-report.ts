/**
 * Markdown report of the commit categoriser run (research only). It states plainly that the
 * categories are rule-derived and not human-validated, how many commits were drawn and from which
 * repositories, the category counts of both arms, the WHAT by WHY cross-tab, the ambiguous count
 * and concrete example commits a human can spot-check.
 */

import { commitDesignSection } from "./commit-fix-design.ts";
import { COMMIT_CATEGORIES, type CommitCategory, type CommitFix } from "./commit-fix-types.ts";

export type Source = "refactoring" | "control" | "actref";

export interface CommitRecord {
	source: Source;
	fix: CommitFix;
	/** The subject matches the simplifying-change keyword pattern. */
	keyword: boolean;
	/** The structural reasons that put a commit in the refactoring-looking arm. */
	structure: string[];
	/** Refactoring types the input file gave (ActRef), when it did. */
	given: string[];
}

export interface RepoDraw {
	repository: string;
	eligible: number;
	examined: number;
	refactoring: number;
	control: number;
}

export interface ReportMeta {
	seed: string;
	generated: string;
	windowMonths: number;
	quota: number;
	tipsPinned: boolean;
	repos: RepoDraw[];
	failures: Array<{ repository: string; message: string }>;
	actref: { file: string; entries: number; rejected: number } | null;
}

const SOURCES: Source[] = ["refactoring", "control", "actref"];
const SOURCE_TITLE: Record<Source, string> = {
	refactoring: "refactoring-looking",
	control: "ordinary control",
	actref: "ActRef-style input",
};

const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const pct = (n: number, d: number): string => (d === 0 ? "-" : `${((100 * n) / d).toFixed(1)}%`);
const short = (hash: string): string => hash.slice(0, 10);

const inSource = (records: readonly CommitRecord[], source: Source) =>
	records.filter((r) => r.source === source);

function countsTable(records: readonly CommitRecord[]): string[] {
	const sources = SOURCES.filter((s) => inSource(records, s).length > 0);
	const head = sources.map((s) => `${SOURCE_TITLE[s]} (n=${inSource(records, s).length})`);
	const rows = COMMIT_CATEGORIES.map((category) => {
		const cells = sources.map((s) => {
			const mine = inSource(records, s);
			const n = mine.filter((r) => r.fix.category === category).length;
			return `${n} (${pct(n, mine.length)})`;
		});
		return `| ${category} | ${cells.join(" | ")} |`;
	});
	return [
		`| category | ${head.join(" | ")} |`,
		`|---|${sources.map(() => "---|").join("")}`,
		...rows,
	];
}

/** The WHAT labels of a record: the input file's when it gave any, else the derived ones. */
const whatOf = (r: CommitRecord): string[] => (r.given.length > 0 ? r.given : r.fix.what);

function crossTab(records: readonly CommitRecord[]): string[] {
	const labelled = records.filter((r) => whatOf(r).length > 0);
	if (labelled.length === 0) return ["No commit carried a WHAT label."];
	const labels = [...new Set(labelled.flatMap(whatOf))].sort();
	const columns = COMMIT_CATEGORIES.filter((c) =>
		labelled.some((r) => r.fix.category === c),
	) as CommitCategory[];
	const rows = labels.map((label) => {
		const counts = columns.map(
			(c) => labelled.filter((r) => r.fix.category === c && whatOf(r).includes(label)).length,
		);
		return `| ${cell(label)} | ${counts.join(" | ")} |`;
	});
	return [
		`| WHAT label | ${columns.join(" | ")} |`,
		`|---|${columns.map(() => "---|").join("")}`,
		...rows,
	];
}

function evidence(r: CommitRecord): string {
	const notes = r.fix.deltas
		.filter((d) => r.fix.kinds.includes(d.kind) || d.verdict === "worsened")
		.flatMap((d) => d.notes.slice(0, 2).map((n) => `${d.kind}: ${n}`));
	const what = r.fix.what.length > 0 ? ` WHAT: ${r.fix.what.join(", ")}.` : "";
	return `${r.fix.reason}.${what} ${notes.slice(0, 3).join("; ")}`.trim();
}

/** Up to `per` examples of each category (refactoring-looking commits first), in a stable order. */
function examples(records: readonly CommitRecord[], per: number): string[] {
	const order = (r: CommitRecord): number => SOURCES.indexOf(r.source);
	const rows = COMMIT_CATEGORIES.flatMap((category) =>
		records
			.filter((r) => r.fix.category === category)
			.sort((a, b) => order(a) - order(b) || a.fix.hash.localeCompare(b.fix.hash))
			.slice(0, per)
			.map(
				(r) =>
					`| ${cell(r.fix.repository)} | \`${short(r.fix.hash)}\` | ${cell(r.fix.subject).slice(0, 80)} | ${r.fix.category}${r.fix.kinds.length > 1 ? ` (${r.fix.kinds.join(", ")})` : ""} | ${cell(evidence(r)).slice(0, 220)} |`,
			),
	);
	return rows.length === 0
		? ["No commits."]
		: ["| repo | commit | subject | category | evidence |", "|---|---|---|---|---|", ...rows];
}

function drawTable(repos: readonly RepoDraw[]): string[] {
	const rows = repos.map(
		(r) => `| ${r.repository} | ${r.eligible} | ${r.examined} | ${r.refactoring} | ${r.control} |`,
	);
	return [
		"| repository | eligible commits | read | refactoring-looking | control |",
		"|---|---|---|---|---|",
		...rows,
	];
}

/** The full markdown report. */
export function renderCommitFixReport(records: readonly CommitRecord[], meta: ReportMeta): string {
	const refactoring = inSource(records, "refactoring");
	const keyword = refactoring.filter((r) => r.keyword).length;
	const ambiguous = records.filter((r) => r.fix.category === "ambiguous").length;
	const used = meta.repos.filter((r) => r.refactoring + r.control > 0).length;
	const out: string[] = [
		"# Commit design-fix categoriser",
		"",
		`Generated ${meta.generated}; seed \`${meta.seed}\`. Research only: nothing here feeds scoring, no model is called, and the only network use is \`git\`.`,
		"",
		"**These categories are rule-derived and not human-validated.** They come from the trellis checker's own findings measured on the parent and child of each commit; no person has checked them. The synthetic gold set in the tests covers the unambiguous cases only; the examples below are for spot-checking, and the ambiguous commits are written as packets for a later model or human pass.",
		"",
		"## What was drawn",
		"",
		`${records.length} commits were categorised: ${refactoring.length} refactoring-looking and ${inSource(records, "control").length} ordinary controls drawn from ${used} of ${meta.repos.length} repositories (survival-test repositories; commits of the last ${meta.windowMonths} months before ${meta.tipsPinned ? "the pinned tips" : "each tip"}, single-parent, touching production \`.py\`, test-only commits excluded; target ${meta.quota} per arm)${meta.actref === null ? "" : `, plus ${inSource(records, "actref").length} from the ActRef-style file \`${meta.actref.file}\` (${meta.actref.entries} entries read, ${meta.actref.rejected} rejected)`}.`,
		"",
		`The refactoring-looking arm is chosen by diff structure (a class removed, at least 2 forwarders removed, or at least 2 handlers removed), not by message: ${keyword} of ${refactoring.length} (${pct(keyword, refactoring.length)}) also match the simplifying-change keyword pattern, so a keyword search would have missed the rest. The control arm has none of those structures and no keyword, matched to the cases by repository and touched-file bucket.`,
		"",
		"## Category counts (why the commit changed design)",
		"",
		...countsTable(records),
		"",
		`Ambiguous commits: **${ambiguous}** of ${records.length}${ambiguous === 0 ? "" : " (packets written when --packets is given)"}.`,
		"",
		"## WHAT by WHY",
		"",
		"Rows are the WHAT label (the input file's refactoring types when it gives them, else the cheap derived label); a commit with several labels counts in each row.",
		"",
		...crossTab(records),
		"",
		"## Example commits for spot-checking",
		"",
		...examples(records, 2),
		"",
		"## Draw per repository",
		"",
		...drawTable(meta.repos),
		"",
		"## Repositories that failed",
		"",
		...(meta.failures.length === 0
			? ["None."]
			: meta.failures.map((f) => `- ${f.repository}: ${f.message}`)),
		"",
		commitDesignSection(),
	];
	return `${out.join("\n")}\n`;
}
