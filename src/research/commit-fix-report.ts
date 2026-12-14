/**
 * Markdown report of the commit categoriser run (research only). It states plainly that the
 * categories are rule-derived and not human-validated, how many commits were drawn and from which
 * repositories, the category counts of both arms, the WHAT by WHY cross-tab, the ambiguous count
 * and concrete example commits a human can spot-check.
 */

import { commitDesignSection } from "./commit-fix-design.ts";
import {
	COMMIT_CATEGORIES,
	type CommitCategory,
	type CommitFix,
	FIX_KINDS,
} from "./commit-fix-types.ts";
import { compareRates, wilson } from "./survival-stats.ts";

export type Source = "keyword" | "control" | "structural" | "actref";

export interface CommitRecord {
	source: Source;
	fix: CommitFix;
	/** The subject matches the simplifying-change keyword pattern. */
	keyword: boolean;
	/** The structural reasons that put a commit in the structural arm. */
	structure: string[];
	/** Refactoring types the input file gave (ActRef), when it did. */
	given: string[];
}

export interface RepoDraw {
	repository: string;
	eligible: number;
	examined: number;
	keyword: number;
	control: number;
	structural: number;
	/** Controls drawn from another size bucket than their case. */
	fallbacks: number;
	/** Keyword cases left without a control. */
	unmatched: number;
}

export interface ReportMeta {
	seed: string;
	generated: string;
	windowMonths: number;
	quota: number;
	tipsPinned: boolean;
	repos: RepoDraw[];
	failures: Array<{ repository: string; message: string }>;
	actref: {
		file: string;
		entries: number;
		rejected: number;
		ignored?: number;
		shaMismatch?: number;
	} | null;
	/** ActRef commits that were not categorised, by reason (most frequent first). */
	skips?: Array<{ reason: string; count: number }>;
	/** The run read only the ActRef file: the arms, their comparison and the draw do not exist. */
	actrefOnly?: boolean;
}

const SOURCES: Source[] = ["keyword", "control", "actref", "structural"];
const SOURCE_TITLE: Record<Source, string> = {
	keyword: "keyword (message)",
	control: "control (no keyword)",
	actref: "ActRef-labelled",
	structural: "structural (coverage only)",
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
					`| ${cell(r.fix.repository)} | ${r.source} | \`${short(r.fix.hash)}\` | ${cell(r.fix.subject).slice(0, 80)} | ${r.fix.category}${r.fix.kinds.length > 1 ? ` (${r.fix.kinds.join(", ")})` : ""} | ${cell(evidence(r)).slice(0, 220)} |`,
			),
	);
	return rows.length === 0
		? ["No commits."]
		: [
				"| repo | arm | commit | subject | category | evidence |",
				"|---|---|---|---|---|---|",
				...rows,
			];
}

function drawTable(repos: readonly RepoDraw[]): string[] {
	const rows = repos.map(
		(r) =>
			`| ${r.repository} | ${r.eligible} | ${r.examined} | ${r.keyword} | ${r.control} | ${r.fallbacks} | ${r.unmatched} | ${r.structural} |`,
	);
	return [
		"| repository | eligible commits | read | keyword | control | controls from another size bucket | cases with no control | structural |",
		"|---|---|---|---|---|---|---|---|",
		...rows,
	];
}

/** A commit scored as fixing a design problem: one kind, or several (`mixed`). */
export const isFixed = (r: CommitRecord): boolean =>
	r.fix.category === "mixed" || (FIX_KINDS as readonly string[]).includes(r.fix.category);

const pc = (x: number): string => `${(100 * x).toFixed(1)}%`;
const ci = (k: number, n: number): string => {
	const w = wilson(k, n);
	return `${pc(w.low)} to ${pc(w.high)}`;
};
const p4 = (p: number): string => (p < 0.0001 ? "< 0.0001" : p.toFixed(4));

/** The keyword-versus-control comparison and what it can and cannot show. */
function comparison(records: readonly CommitRecord[]): string[] {
	const [kw, ctl] = [inSource(records, "keyword"), inSource(records, "control")];
	const count = (rs: readonly CommitRecord[]) => rs.filter(isFixed).length;
	const unsure = (rs: readonly CommitRecord[]) =>
		rs.filter((r) => r.fix.category === "ambiguous").length;
	const [k1, k2] = [count(kw), count(ctl)];
	const t = compareRates(k1, kw.length, k2, ctl.length);
	const lenient = compareRates(k1 + unsure(kw), kw.length, k2 + unsure(ctl), ctl.length);
	const head = [
		"A commit counts as **fixed** when the rules place it in one of the six design kinds or in `mixed`; `ambiguous` is not counted (the lenient row counts it).",
		"",
	];
	if (t.difference === null)
		return [...head, "One arm is empty, so no comparison can be made on this run."];
	const row = (name: string, fixed: number, n: number) =>
		`| ${name} | ${fixed} of ${n} | ${pc(fixed / n)} | ${ci(fixed, n)} |`;
	return [
		...head,
		"| arm | fixed | rate | 95% Wilson interval |",
		"|---|---|---|---|",
		row("keyword (message)", k1, kw.length),
		row("control (no keyword)", k2, ctl.length),
		"",
		`Keyword minus control: ${pc((t.rate1 ?? 0) - (t.rate2 ?? 0))} (Newcombe 95% interval ${pc(t.difference.low)} to ${pc(t.difference.high)}); Fisher's exact two-sided p = ${p4(t.pValue)}. Counting ambiguous commits as fixed: p = ${p4(lenient.pValue)}, interval ${pc(lenient.difference?.low ?? 0)} to ${pc(lenient.difference?.high ?? 0)}.`,
		"",
		"**What this comparison can show.** The arms are chosen by signals the categoriser never reads: the keyword arm by the words of the commit message (which the rules ignore), the control by the absence of those words, matched on repository and touched-line-count bucket. So a clearly higher fixed rate among keyword commits is evidence that the rule outputs track something authors call simplification, and a similar rate would count against that.",
		"",
		"**What it cannot show.** It does not show that any single category is correct, and it is not precision or recall: no person labelled a commit. A message keyword is a noisy proxy for a design fix (many keyword commits are not design fixes, many design fixes carry no keyword), so a small difference says little and a large one does not validate the labels. Commits are pooled across repositories under per-repository quotas, the controls are matched but the test treats the arms as independent, and the rule outputs are themselves unvalidated.",
		"",
	];
}

/** Category counts of the structural arm, reported on its own as a coverage check. */
function coverage(records: readonly CommitRecord[]): string[] {
	const mine = inSource(records, "structural");
	if (mine.length === 0) return ["No structural-arm commits were drawn."];
	const rows = COMMIT_CATEGORIES.map((category) => {
		const n = mine.filter((r) => r.fix.category === category).length;
		return `| ${category} | ${n} (${pct(n, mine.length)}) |`;
	}).filter((_, i) => mine.some((r) => r.fix.category === COMMIT_CATEGORIES[i]));
	return [`| category | structural arm (n=${mine.length}) |`, "|---|---|", ...rows];
}

/** The arm bullets of the draw section (the survival-repository run only). */
function armNotes(controls: number, fallbacks: number, unmatched: number): string[] {
	return [
		"- **keyword**: the subject matches the survival test's simplifying-change keyword pattern. Chosen by the commit message alone; the rules never read it.",
		`- **control**: no keyword match, matched to each keyword case on repository and touched-line-count bucket (1-10, 11-50, 51-200, 200+ lines added plus removed). ${fallbacks} of ${controls} controls came from another size bucket because the repository had none left in the case's bucket; ${unmatched} keyword cases got no control.`,
		"- **structural**: no keyword, but the diff removes a class, at least 2 forwarders or at least 2 handlers. This arm is chosen by the same structure the rules credit, so it is circular as a test and is reported only as a coverage check (below), never compared with the control.",
		"",
	];
}

/** A run-summary note for rows whose `sha` and URL hash disagree (empty when none). */
function shaNote(meta: ReportMeta): string {
	const n = meta.actref?.shaMismatch ?? 0;
	return n === 0
		? ""
		: ` Note: ${n} rows had a \`sha\` that differs from the hash in their URL; the \`sha\` was used.`;
}

/** The draw paragraph of an ActRef-only run: no survival repository was mined. */
function actrefOnlyParagraph(records: readonly CommitRecord[], meta: ReportMeta): string {
	const file = meta.actref === null ? "the ActRef file" : `\`${meta.actref.file}\``;
	const read =
		meta.actref === null
			? ""
			: ` (${meta.actref.entries} commits read, ${meta.actref.rejected} rows rejected, ${meta.actref.ignored ?? 0} rows ignored for a \`match_type\` other than TP or FN)`;
	return `${records.length} commits were categorised from ${file}${read}.${shaNote(meta)} This is an ActRef-only run: the survival repositories were not mined, so there is no keyword, control or structural arm and no comparison between them.`;
}

/** How many ActRef commits were not categorised, and why (each reason counted by name). */
function skipSection(records: readonly CommitRecord[], meta: ReportMeta): string[] {
	const skips = meta.skips ?? [];
	const total = skips.reduce((n, s) => n + s.count, 0);
	return [
		"## ActRef commits skipped",
		"",
		`${inSource(records, "actref").length} of ${meta.actref?.entries ?? 0} ActRef commits were categorised; ${total} were skipped before any rule ran.`,
		"",
		...(skips.length === 0
			? ["None."]
			: [
					"| reason | commits |",
					"|---|---|",
					...skips.map((s) => `| ${cell(s.reason)} | ${s.count} |`),
				]),
		"",
	];
}

/** The full markdown report. */
export function renderCommitFixReport(records: readonly CommitRecord[], meta: ReportMeta): string {
	const [keyword, control, structural] = [
		inSource(records, "keyword"),
		inSource(records, "control"),
		inSource(records, "structural"),
	];
	const ambiguous = records.filter((r) => r.fix.category === "ambiguous").length;
	const used = meta.repos.filter((r) => r.keyword + r.control + r.structural > 0).length;
	const fallbacks = meta.repos.reduce((n, r) => n + r.fallbacks, 0);
	const unmatched = meta.repos.reduce((n, r) => n + r.unmatched, 0);
	const only = meta.actrefOnly === true;
	const out: string[] = [
		"# Commit design-fix categoriser",
		"",
		`Generated ${meta.generated}; seed \`${meta.seed}\`. Research only: nothing here feeds scoring, no model is called, and the only network use is \`git\`.`,
		"",
		"**These categories are rule-derived and not human-validated.** They come from the trellis checker's own findings measured on the parent and child of each commit; no person has checked them. The synthetic gold set in the tests covers the unambiguous cases only; the examples below are for spot-checking, and the ambiguous commits are written as packets for a later model or human pass.",
		"",
		"## What was drawn",
		"",
		...(only
			? [actrefOnlyParagraph(records, meta), ""]
			: [
					`${records.length} commits were categorised from ${used} of ${meta.repos.length} repositories (survival-test repositories; commits of the last ${meta.windowMonths} months before ${meta.tipsPinned ? "the pinned tips" : "each tip"}, single-parent, touching production \`.py\`, test-only commits excluded; target ${meta.quota} per arm per repository): ${keyword.length} keyword, ${control.length} control, ${structural.length} structural${meta.actref === null ? "" : `, ${inSource(records, "actref").length} ActRef-labelled from \`${meta.actref.file}\` (${meta.actref.entries} entries read, ${meta.actref.rejected} rejected)`}.${shaNote(meta)}`,
					"",
					...armNotes(control.length, fallbacks, unmatched),
					"## Keyword versus control",
					"",
					...comparison(records),
				]),
		"## Category counts (why the commit changed design)",
		"",
		...countsTable(records),
		"",
		...(only
			? []
			: [
					"The structural column is a coverage check only (see above); do not read it against the control column.",
					"",
				]),
		`Ambiguous commits: **${ambiguous}** of ${records.length}${ambiguous === 0 ? "" : " (packets written when --packets is given)"}.`,
		"",
		"## WHAT by WHY",
		"",
		"Rows are the WHAT label (the input file's refactoring types when it gives them, else the cheap derived label); a commit with several labels counts in each row.",
		"",
		...crossTab(records),
		"",
		...(only
			? []
			: [
					"## Structural arm: coverage check",
					"",
					"Whether the categoriser finds anything at all in commits that visibly remove a class, forwarders or handlers. It says nothing about precision, because these commits were chosen by the structure the rules credit.",
					"",
					...coverage(records),
					"",
				]),
		"## Example commits for spot-checking",
		"",
		...examples(records, 2),
		"",
		...(meta.actref === null ? [] : skipSection(records, meta)),
		...(only ? [] : ["## Draw per repository", "", ...drawTable(meta.repos), ""]),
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
