/**
 * Joins the three blind jury files back onto the key (research only). A pair becomes a contrast
 * only when the jury majority says BEFORE yes and AFTER no (strict); the other outcomes are
 * counted and reported. The result holds no code: each side is re-located from its checkout.
 */
import type { Contrast, KeyRow } from "./contrast-types.ts";
import { type JuryLabel, juryVote } from "./model-jury.ts";

export type Jury = Readonly<Record<string, Readonly<Record<string, JuryLabel>>>>;

/** The jurors a join accepts, by the name of their label file. */
export const JURORS = ["haiku", "opus", "sonnet"] as const;

export const OUTCOMES = ["yes/no", "yes/yes", "no/no", "no/yes", "unresolved"] as const;
export type JuryOutcome = (typeof OUTCOMES)[number];

export interface JoinRow {
	source: string;
	kind: string;
	heldout: boolean;
	outcomes: Record<JuryOutcome, number>;
}

export interface Joined {
	contrasts: Contrast[];
	rows: JoinRow[];
}

const outcomeOf = (before: JuryLabel, after: JuryLabel): JuryOutcome =>
	before === "unsure" || after === "unsure" ? "unresolved" : (`${before}/${after}` as JuryOutcome);

function votesFor(jury: Jury, names: readonly string[], id: string): JuryLabel[] {
	return names.map((name) => {
		const label = jury[name]?.[id];
		if (label === undefined) throw new Error(`juror ${name} did not label ${id}`);
		return label;
	});
}

/** Join the key with the jurors' label maps; a juror missing any item is an error. */
export function joinJury(
	key: readonly KeyRow[],
	jury: Jury,
	heldout?: ReadonlySet<string>,
): Joined {
	const names = Object.keys(jury).sort();
	if (names.join(",") !== JURORS.join(","))
		throw new Error(
			`the jury needs exactly the three jurors ${JURORS.join(", ")}; got ${names.join(", ") || "none"}`,
		);
	const byPair = new Map<string, { violation?: KeyRow; clean?: KeyRow }>();
	for (const row of key) byPair.set(row.pairId, { ...byPair.get(row.pairId), [row.side]: row });
	const table = new Map<string, JoinRow>();
	const contrasts: Contrast[] = [];
	for (const pair of [...byPair.values()]) {
		if (pair.violation === undefined || pair.clean === undefined) continue;
		const before = votesFor(jury, names, pair.violation.id);
		const after = votesFor(jury, names, pair.clean.id);
		const outcome = outcomeOf(juryVote(before), juryVote(after));
		const base = pair.violation.contrast;
		const tagged = heldout === undefined ? base.heldout : heldout.has(base.violation.repo);
		const tag = `${base.source}\0${base.kind}\0${tagged}`;
		const row = table.get(tag) ?? {
			source: base.source,
			kind: base.kind,
			heldout: tagged,
			outcomes: { "yes/no": 0, "yes/yes": 0, "no/no": 0, "no/yes": 0, unresolved: 0 },
		};
		row.outcomes[outcome] += 1;
		table.set(tag, row);
		if (outcome === "yes/no")
			contrasts.push({ ...base, heldout: tagged, juryVotes: { violation: before, clean: after } });
	}
	return {
		contrasts: contrasts.sort((a, b) => (a.pairId < b.pairId ? -1 : 1)),
		rows: [...table.values()].sort((a, b) =>
			`${a.source}${a.kind}${a.heldout}` < `${b.source}${b.kind}${b.heldout}` ? -1 : 1,
		),
	};
}
