/**
 * The blind jury file of the real routed contrasts (research only). Both sides of every pair
 * become separate items in one shuffled list: ids are salted hashes carrying no side or pair
 * information, and the excerpt is the exact masked preamble-off packet text, nothing else. The key
 * (id to pair, side, source, repository, path, kind and the whole contrast) is written apart and
 * stays away from the jurors.
 */
import { createHash } from "node:crypto";
import { partialNote } from "../review/jev/questions.ts";
import { buildContrast, type ContrastRoots, type Scans } from "./contrast-items.ts";
import type { Contrast, KeyRow, SideName } from "./contrast-types.ts";
import { GOLD_QUESTIONS } from "./gold-sampling.ts";
import type { BlindItem } from "./harness-routed.ts";
import type { Item } from "./model-harness.ts";

const digest = (...parts: string[]): string =>
	createHash("sha256").update(parts.join("\0")).digest("hex");

export const blindId = (seed: string, pairId: string, side: SideName): string =>
	digest(seed, "id", pairId, side).slice(0, 16);

/**
 * The excerpts of the preamble-off packet. With `partialNote` a partial packet starts with the
 * same "Showing N of M ..." sentence the Jev reviewer gets; off by default, because the first
 * real jury ran without it.
 */
export const excerptOf = (item: Item, withNote: boolean): string => {
	const note = item.packets.off.partial;
	const head = withNote && note !== null ? [partialNote(note)] : [];
	return [
		...head,
		...item.packets.off.record.excerpts.flatMap((e) => [`--- ${e.file}`, e.text]),
	].join("\n");
};

/** Tag every contrast by its violation repository: held-out repositories, whatever the source. */
export function tagHeldout(
	contrasts: readonly Contrast[],
	heldout: ReadonlySet<string>,
): Contrast[] {
	return contrasts.map((c) => ({ ...c, heldout: heldout.has(c.violation.repo) }));
}

export interface Dump {
	blind: BlindItem[];
	key: KeyRow[];
	/** Pairs with a side that could not be re-located or built. */
	unlocatable: string[];
}

export async function dumpContrasts(
	contrasts: readonly Contrast[],
	roots: ContrastRoots,
	seed: string,
	options: { partialNote?: boolean } = {},
): Promise<Dump> {
	const scans: Scans = new Map();
	const rows: { blind: BlindItem; key: KeyRow }[] = [];
	const unlocatable: string[] = [];
	for (const contrast of contrasts) {
		const built = await buildContrast(contrast, roots, scans);
		if (built.violation === null || built.clean === null) {
			unlocatable.push(contrast.pairId);
			continue;
		}
		for (const side of ["violation", "clean"] as const) {
			const item = built[side];
			if (item === null) continue;
			const id = blindId(seed, contrast.pairId, side);
			const where = contrast[side];
			rows.push({
				blind: {
					id,
					kind: contrast.kind,
					question: GOLD_QUESTIONS[`aposd.${contrast.kind}`],
					excerpt: excerptOf(item, options.partialNote === true),
				},
				key: {
					id,
					pairId: contrast.pairId,
					side,
					source: contrast.source,
					repo: where.repo,
					path: where.path,
					kind: contrast.kind,
					contrast,
				},
			});
		}
	}
	rows.sort((a, b) =>
		digest(seed, "order", a.blind.id) < digest(seed, "order", b.blind.id) ? -1 : 1,
	);
	return { blind: rows.map((r) => r.blind), key: rows.map((r) => r.key), unlocatable };
}

export interface Counts {
	/** Candidate pairs per source, kind and held-out tag. */
	rows: { source: string; kind: string; heldout: boolean; pairs: number; routed: number }[];
}

/** Candidate pairs per source and kind, with how many have a violation side routed to a model. */
export function candidateCounts(contrasts: readonly Contrast[]): Counts["rows"] {
	const table = new Map<string, Counts["rows"][number]>();
	for (const c of contrasts) {
		const key = `${c.source}\0${c.kind}\0${c.heldout}`;
		const row = table.get(key) ?? {
			source: c.source,
			kind: c.kind,
			heldout: c.heldout,
			pairs: 0,
			routed: 0,
		};
		row.pairs += 1;
		if (c.violation.band === "needs-model") row.routed += 1;
		table.set(key, row);
	}
	return [...table.values()].sort((a, b) =>
		`${a.source}${a.kind}${a.heldout}` < `${b.source}${b.kind}${b.heldout}` ? -1 : 1,
	);
}
