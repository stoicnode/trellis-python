/**
 * Candidate commit sampling for the commit categoriser (research only). The refactoring-looking
 * arm is chosen by DIFF STRUCTURE read from the parent and child text (a class removed, forwarders
 * removed, handlers removed), never by the commit message alone; the message is only recorded, so
 * the report shows how many of the arm a keyword search would have found. The control arm is
 * ordinary commits with none of those signals and no simplifying keyword, matched to the cases by
 * repository and touched-file bucket. Draws are seeded by hash, so a re-run on the same clone and
 * tip selects the same commits.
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

export type Arm = "refactoring" | "control";

export interface Drawn {
	input: CommitInput;
	arm: Arm;
	/** The structural reasons (refactoring arm) behind the draw. */
	structure: string[];
	/** Whether the subject matches the survival test's simplifying-change keyword pattern. */
	keyword: boolean;
}

export interface SampleSpec {
	repository: string;
	root: string;
	tip: string;
	sinceIso: string;
	scopes: readonly string[];
	seed: string;
	/** Refactoring-looking commits wanted; the control arm draws the same number. */
	quota: number;
	/** Most candidate commits read per repository. */
	maxExamine: number;
}

export interface Sampled {
	drawn: Drawn[];
	/** Candidate commits of the window (single-parent, production Python, not test-only). */
	eligible: number;
	examined: number;
}

const rank = (seed: string, repository: string, hash: string): string =>
	createHash("sha256").update(`${seed}\0${repository}\0${hash}`).digest("hex");

/** Touched-file buckets used to match controls to cases. */
export const bucketOf = (files: number): string => (files <= 1 ? "1" : files <= 3 ? "2-3" : "4+");

/** Pair each case with an unused control of its bucket, else any unused control. */
export function matchControls(cases: readonly Drawn[], pool: readonly Drawn[]): Drawn[] {
	const free = [...pool];
	return cases.flatMap((c) => {
		const bucket = bucketOf(c.input.parent.size + c.input.child.size);
		const at = free.findIndex((d) => bucketOf(d.input.parent.size + d.input.child.size) === bucket);
		const [match] = free.splice(at >= 0 ? at : 0, 1);
		return match === undefined ? [] : [match];
	});
}

/** Draw the refactoring-looking commits and a matched control pool of one repository. */
export async function sampleRepository(spec: SampleSpec): Promise<Sampled> {
	const all = await listCandidates(spec.root, spec.tip, spec.sinceIso, spec.scopes);
	const order: Candidate[] = [...all].sort((a, b) =>
		rank(spec.seed, spec.repository, a.hash).localeCompare(
			rank(spec.seed, spec.repository, b.hash),
		),
	);
	const cases: Drawn[] = [];
	const pool: Drawn[] = [];
	let examined = 0;
	for (const candidate of order) {
		if (
			examined >= spec.maxExamine ||
			(cases.length >= spec.quota && pool.length >= spec.quota * 2)
		)
			break;
		examined++;
		const read = await readCommit(spec.root, spec.repository, candidate.hash, spec.scopes);
		if (!read.ok) continue;
		const structure = structureReasons(structuralSignal(read.input));
		const keyword = ACT_REF_PATTERN.test(candidate.subject);
		if (structure.length > 0 && cases.length < spec.quota)
			cases.push({ input: read.input, arm: "refactoring", structure, keyword });
		else if (structure.length === 0 && !keyword && pool.length < spec.quota * 2)
			pool.push({ input: read.input, arm: "control", structure, keyword });
	}
	const controls = matchControls(cases, pool);
	return { drawn: [...cases, ...controls], eligible: all.length, examined };
}
