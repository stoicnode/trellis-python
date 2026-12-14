/**
 * Candidate commit sampling for the commit categoriser (research only). Three arms, chosen by
 * signals the scorer never reads:
 *   keyword     the subject matches the survival test's simplifying-change keyword pattern (and the
 *               ActRef labels, when an ActRef file is given: read separately by the run);
 *   control     no keyword match, matched to the keyword cases by repository and touched-line-count
 *               bucket;
 *   structural  no keyword, but the diff structure removes a class, forwarders or handlers: kept
 *               for coverage only. It is chosen by the very structure the scorer credits, so its
 *               counts are never compared with the control as if they were a test.
 * Draws are seeded by hash, so a re-run on the same clone and tip selects the same commits.
 */

import { createHash } from "node:crypto";
import { type Candidate, listCandidates, readCommit } from "./commit-fix-git.ts";
import type { CommitInput } from "./commit-fix-types.ts";
import { ACT_REF_PATTERN, classSpan } from "./survival-text.ts";

export interface StructuralSignal {
	classesRemoved: number;
	forwardersRemoved: number;
	handlersRemoved: number;
}

/** A forwarder-shaped function: its only statement returns a call of a dotted name. */
const FORWARDER =
	/^[ \t]*(?:async[ \t]+)?def[ \t]+\w+[^\n]*:\n[ \t]+return[ \t]+[\w.]+\.\w+\([^\n]*\)[ \t]*\n/gm;
const HANDLER = /^[ \t]*except\b/gm;
const CLASS = /^[ \t]*class[ \t]+(\w+)/gm;

const count = (trees: ReadonlyMap<string, string>, pattern: RegExp): number =>
	[...trees.values()].reduce((n, text) => n + (text.match(pattern)?.length ?? 0), 0);

const classes = (trees: ReadonlyMap<string, string>): Set<string> =>
	new Set([...trees.values()].flatMap((t) => [...t.matchAll(CLASS)].map((m) => m[1] ?? "")));

/** Structure counts of a commit; each is a net removal (never negative). */
export function structuralSignal(input: CommitInput): StructuralSignal {
	const after = classes(input.child);
	const removed = [...classes(input.parent)].filter(
		(name) =>
			!after.has(name) && [...input.parent.values()].some((t) => classSpan(t, name) !== null),
	);
	const net = (pattern: RegExp) =>
		Math.max(0, count(input.parent, pattern) - count(input.child, pattern));
	return {
		classesRemoved: removed.length,
		forwardersRemoved: net(FORWARDER),
		handlersRemoved: net(HANDLER),
	};
}

/** Why a commit looks like a refactoring by structure (empty when it does not). */
export function structureReasons(signal: StructuralSignal): string[] {
	return [
		...(signal.classesRemoved > 0 ? [`${signal.classesRemoved} class(es) removed`] : []),
		...(signal.forwardersRemoved >= 2 ? [`${signal.forwardersRemoved} forwarders removed`] : []),
		...(signal.handlersRemoved >= 2 ? [`${signal.handlersRemoved} handlers removed`] : []),
	];
}

export type Arm = "keyword" | "control" | "structural";

export interface Drawn {
	input: CommitInput;
	arm: Arm;
	/** The structural reasons (structural arm) behind the draw, else empty. */
	structure: string[];
	/** Whether the subject matches the survival test's simplifying-change keyword pattern. */
	keyword: boolean;
	/** Control only: the control had to come from another size bucket than its case. */
	fallback: boolean;
}

export interface SampleSpec {
	repository: string;
	root: string;
	tip: string;
	sinceIso: string;
	scopes: readonly string[];
	seed: string;
	/** Keyword commits wanted; the control arm draws the same number, the structural arm too. */
	quota: number;
	/** Most candidate commits read per repository for the control pool and structural arm. */
	maxExamine: number;
}

export interface Sampled {
	drawn: Drawn[];
	/** Candidate commits of the window (single-parent, production Python, not test-only). */
	eligible: number;
	examined: number;
	/** Keyword cases left without a control (the pool ran out). */
	unmatched: number;
}

const rank = (seed: string, repository: string, hash: string): string =>
	createHash("sha256").update(`${seed}\0${repository}\0${hash}`).digest("hex");

/** Lines added plus removed over the touched files, by multiset difference of their lines. */
export function touchedLines(input: CommitInput): number {
	const diff = (from: string, to: string): number => {
		const left = new Map<string, number>();
		for (const line of from.split("\n")) left.set(line, (left.get(line) ?? 0) + 1);
		let shared = 0;
		const total = to.split("\n");
		for (const line of total) {
			const have = left.get(line) ?? 0;
			if (have > 0) {
				left.set(line, have - 1);
				shared++;
			}
		}
		return from.split("\n").length - shared + (total.length - shared);
	};
	let sum = 0;
	const seen = new Set<string>();
	for (const [path, before] of input.parent) {
		const to = input.renames.get(path) ?? path;
		seen.add(to);
		sum += diff(before, input.child.get(to) ?? "");
	}
	for (const [path, after] of input.child) if (!seen.has(path)) sum += diff("", after);
	return sum;
}

/** Touched-line-count buckets used to match controls to cases. */
export const bucketOf = (lines: number): string =>
	lines <= 10 ? "1-10" : lines <= 50 ? "11-50" : lines <= 200 ? "51-200" : "200+";

const bucketOfInput = (input: CommitInput): string => bucketOf(touchedLines(input));

export interface Matched {
	controls: Drawn[];
	/** Controls that came from another bucket than their case. */
	fallbacks: number;
	/** Cases that got no control. */
	unmatched: number;
}

/** Pair each case with an unused control of its bucket, else (flagged) any unused control. */
export function matchControls(cases: readonly Drawn[], pool: readonly Drawn[]): Matched {
	const free = [...pool];
	const controls: Drawn[] = [];
	let fallbacks = 0;
	let unmatched = 0;
	for (const c of cases) {
		const bucket = bucketOfInput(c.input);
		const at = free.findIndex((d) => bucketOfInput(d.input) === bucket);
		const [match] = free.splice(at >= 0 ? at : 0, 1);
		if (match === undefined) unmatched++;
		else {
			if (at < 0) fallbacks++;
			controls.push({ ...match, fallback: at < 0 });
		}
	}
	return { controls, fallbacks, unmatched };
}

const byRank = (spec: SampleSpec, all: readonly Candidate[]): Candidate[] =>
	[...all].sort((a, b) =>
		rank(spec.seed, spec.repository, a.hash).localeCompare(
			rank(spec.seed, spec.repository, b.hash),
		),
	);

/** The keyword cases: candidates whose subject matches, read in rank order up to the quota. */
async function keywordCases(spec: SampleSpec, order: readonly Candidate[]): Promise<Drawn[]> {
	const cases: Drawn[] = [];
	for (const candidate of order.filter((c) => ACT_REF_PATTERN.test(c.subject))) {
		if (cases.length >= spec.quota) break;
		const read = await readCommit(spec.root, spec.repository, candidate.hash, spec.scopes);
		if (read.ok)
			cases.push({
				input: read.input,
				arm: "keyword",
				structure: [],
				keyword: true,
				fallback: false,
			});
	}
	return cases;
}

/** The structural arm and the control pool, both from candidates without a keyword. */
async function plainCommits(spec: SampleSpec, order: readonly Candidate[]) {
	const pool: Drawn[] = [];
	const structural: Drawn[] = [];
	let examined = 0;
	for (const candidate of order.filter((c) => !ACT_REF_PATTERN.test(c.subject))) {
		const full = structural.length >= spec.quota && pool.length >= spec.quota * 3;
		if (examined >= spec.maxExamine || full) break;
		examined++;
		const read = await readCommit(spec.root, spec.repository, candidate.hash, spec.scopes);
		if (!read.ok) continue;
		const structure = structureReasons(structuralSignal(read.input));
		const base = { input: read.input, structure, keyword: false, fallback: false };
		if (structure.length > 0 && structural.length < spec.quota)
			structural.push({ ...base, arm: "structural" });
		else if (pool.length < spec.quota * 3) pool.push({ ...base, arm: "control", structure: [] });
	}
	return { pool, structural, examined };
}

/** Draw the keyword cases, a matched control per case and the coverage-only structural arm. */
export async function sampleRepository(spec: SampleSpec): Promise<Sampled> {
	const all = await listCandidates(spec.root, spec.tip, spec.sinceIso, spec.scopes);
	const order = byRank(spec, all);
	const cases = await keywordCases(spec, order);
	const { pool, structural, examined } = await plainCommits(spec, order);
	const matched = matchControls(cases, pool);
	return {
		drawn: [...cases, ...matched.controls, ...structural],
		eligible: all.length,
		examined,
		unmatched: matched.unmatched,
	};
}
