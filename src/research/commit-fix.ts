/**
 * Commit categoriser (research only; outside `trellis audit`; no model, no network, no scoring
 * input): which APOSD design problem did a commit fix? The parent and child versions of the
 * touched Python files are measured with the trellis checker, per-kind deltas are computed, and a
 * rule settles the clear cases. Only `ambiguous` commits carry a packet (data; no model is called).
 */

import { FINDING_KINDS, scanSide } from "./commit-fix-facts.ts";
import {
	densityDelta,
	findingKindDelta,
	type KindOutcome,
	shallowDelta,
} from "./commit-fix-kinds.ts";
import type {
	CommitCategory,
	CommitFix,
	CommitInput,
	CommitPacket,
	FixKind,
	KindDelta,
	PacketFile,
} from "./commit-fix-types.ts";
import { reformatOnly, whatLabels } from "./commit-fix-what.ts";

/** The design problem each kind names, for the packet question. */
export const PROBLEMS: Record<FixKind, string> = {
	"shallow-module": "a shallow class (an interface about as large as the work it hides)",
	"pass-through-method": "pass-through methods (forwarders that add nothing)",
	"pass-through-variable": "a pass-through variable (a parameter threaded through intermediaries)",
	"pass-through-class": "a pass-through class (most methods forward to one delegate)",
	"exception-density": "exception-handling density (special cases the interface could define away)",
	"repeated-handler": "the same except body repeated across functions",
};

/**
 * When the specific kind is fixed in a file, the general kind fixed in the same file is the same
 * change seen from a coarser rule (forwarders removed also makes the class less shallow), so only
 * the specific one counts. Pairs are [specific, general].
 */
export const OVERLAPS: ReadonlyArray<readonly [FixKind, FixKind]> = [
	["pass-through-class", "shallow-module"],
	["pass-through-method", "shallow-module"],
	["pass-through-variable", "pass-through-method"],
	["repeated-handler", "exception-density"],
];

/** Lines of each packet file; a longer file is cut and says so. */
export const PACKET_LINES = 60;
const PACKET_FILES = 3;

/** Drop the general kind of every overlap pair whose specific kind is fixed in the same file. */
export function applyOverlaps(deltas: readonly KindDelta[]): KindDelta[] {
	const by = new Map(deltas.map((d) => [d.kind, d]));
	return deltas.map((d) => {
		const winner = OVERLAPS.find(([specific, general]) => {
			const s = by.get(specific);
			return (
				general === d.kind &&
				d.verdict !== "none" &&
				s?.verdict === "fixed" &&
				s.paths.some((p) => d.paths.includes(p))
			);
		});
		if (winner === undefined) return d;
		return {
			...d,
			verdict: "none",
			notes: [...d.notes, `counted once as ${winner[0]} (same file)`],
		};
	});
}

const joinKinds = (kinds: readonly FixKind[]): string => kinds.join(", ");

interface Decision {
	category: CommitCategory;
	kinds: FixKind[];
	reason: string;
}

/** The category rule over the per-kind verdicts (after the overlap rule). */
export function decide(deltas: readonly KindDelta[]): Decision {
	const of = (verdict: KindDelta["verdict"]): FixKind[] =>
		deltas.filter((d) => d.verdict === verdict).map((d) => d.kind);
	const fixed = of("fixed");
	const unsure = of("ambiguous");
	const worse = of("worsened");
	if (fixed.length === 0 && unsure.length === 0)
		return {
			category: "no-design-problem",
			kinds: [],
			reason:
				worse.length > 0
					? `no kind improved (${joinKinds(worse)} only got worse)`
					: "no design finding of any kind was removed or improved",
		};
	if (fixed.length === 0)
		return {
			category: "ambiguous",
			kinds: unsure,
			reason: `evidence near the margin or conflicting for ${joinKinds(unsure)}`,
		};
	if (unsure.length > 0 || worse.length > 0)
		return {
			category: "ambiguous",
			kinds: [...fixed, ...unsure],
			reason: `${joinKinds(fixed)} improved but ${joinKinds([...unsure, ...worse])} is uncertain or worse`,
		};
	if (fixed.length > 1)
		return {
			category: "mixed",
			kinds: fixed,
			reason: `several kinds improved: ${joinKinds(fixed)}`,
		};
	return { category: fixed[0] as FixKind, kinds: fixed, reason: `${fixed[0]} improved` };
}

function capped(tree: ReadonlyMap<string, string>, paths: readonly string[]): PacketFile[] {
	return paths.slice(0, PACKET_FILES).flatMap((path) => {
		const text = tree.get(path);
		if (text === undefined) return [];
		const lines = text.split("\n");
		return [
			{
				path,
				text: lines.slice(0, PACKET_LINES).join("\n"),
				truncated: lines.length > PACKET_LINES,
			},
		];
	});
}

function packetOf(
	input: CommitInput,
	decision: Decision,
	deltas: KindDelta[],
	outcomes: KindOutcome[],
): CommitPacket {
	const named = deltas.flatMap((d) => (decision.kinds.includes(d.kind) ? d.paths : []));
	const before = [...new Set(named)].filter((p) => input.parent.has(p));
	const paths = before.length > 0 ? before : [...input.parent.keys()].sort();
	const after = paths.map((p) => input.renames.get(p) ?? p).filter((p) => input.child.has(p));
	const fresh = [...input.child.keys()].filter((p) => !input.parent.has(p)).sort();
	const problems =
		decision.kinds.length === 0
			? "a design problem"
			: decision.kinds.map((k) => PROBLEMS[k]).join("; ");
	return {
		repository: input.repository,
		hash: input.hash,
		subject: input.subject,
		question: `Did this commit fix ${problems}? Answer yes or no.`,
		reason: decision.reason,
		candidateKinds: decision.kinds,
		deltas,
		before: capped(input.parent, paths),
		after: capped(input.child, [...after, ...fresh]),
		unit: outcomes.flatMap((o) => o.packets)[0] ?? null,
	};
}

const trivial = (input: CommitInput, what: string[]): CommitFix | null =>
	reformatOnly(input)
		? {
				repository: input.repository,
				hash: input.hash,
				subject: input.subject,
				category: "no-design-problem",
				kinds: [],
				what,
				deltas: [],
				reason:
					input.renames.size > 0
						? "pure rename or move (text identical)"
						: "reformat only (text identical up to whitespace)",
				packet: null,
			}
		: null;

/** Categorise one commit from the touched files of its parent and child. */
export async function categoriseCommit(input: CommitInput): Promise<CommitFix> {
	const what = whatLabels(input);
	const quick = trivial(input, what);
	if (quick !== null) return quick;
	const [parent, child] = [await scanSide(input.parent), await scanSide(input.child)];
	const outcomes: KindOutcome[] = [
		shallowDelta(parent, child, input),
		densityDelta(parent, child, input),
		...FINDING_KINDS.map((kind) => ({
			delta: findingKindDelta(kind, parent, child, input),
			packets: [],
		})),
	];
	const deltas = applyOverlaps(outcomes.map((o) => o.delta));
	const decision = decide(deltas);
	return {
		repository: input.repository,
		hash: input.hash,
		subject: input.subject,
		category: decision.category,
		kinds: decision.kinds,
		what,
		deltas,
		reason: decision.reason,
		packet: decision.category === "ambiguous" ? packetOf(input, decision, deltas, outcomes) : null,
	};
}

/** The packets of every ambiguous commit as JSON Lines (empty string when there are none). */
export function commitPacketsJsonl(results: readonly CommitFix[]): string {
	return results
		.flatMap((r) => (r.packet === null ? [] : [`${JSON.stringify(r.packet)}\n`]))
		.join("");
}
