/**
 * HuggingFace `ronantakizawa/github-codereview` Python triplets (review comment, before, after).
 * The licence is unconfirmed: rows are fetched at run time into a temp directory and only ids,
 * hashes and this filter are ever committed. The fetcher takes an injectable `fetch`; tests use a
 * fixture, never the network.
 */
import { z } from "zod";
import { type ExtraItem, extraId, type HostLog, sha } from "./extra-sources.ts";
import type { HarnessKind } from "./model-harness.ts";

export const HF_DATASET = "ronantakizawa/github-codereview";
const ROWS_URL = "https://datasets-server.huggingface.co/rows";
const PAGE = 100;

const SHALLOW_WORDS =
	/\b(wrapper|pass[- ]through|just calls|only calls|adds nothing|thin (class|layer|wrapper)|unnecessary (class|indirection))\b/i;
const DENSITY_WORDS =
	/\b(swallow\w*|bare except|catch and ignore|too many try|silently (ignore|catch)|except pass|too many (exceptions|handlers))\b/i;

/** The harness kind a review comment points at, or null. */
export function commentKind(comment: string): HarnessKind | null {
	if (DENSITY_WORDS.test(comment)) return "exception-density";
	if (SHALLOW_WORDS.test(comment)) return "shallow-module";
	return null;
}

const ALIASES = {
	comment: ["comment", "review_comment", "reviewer_comment", "comment_text"],
	before: ["before", "code_before", "original_code", "old_code", "before_code"],
	after: ["after", "code_after", "fixed_code", "new_code", "after_code"],
	language: ["language", "lang"],
} as const;

const rowsSchema = z.object({
	rows: z.array(z.object({ row_idx: z.number(), row: z.record(z.string(), z.unknown()) })),
	num_rows_total: z.number().optional(),
});

function pick(row: Record<string, unknown>, names: readonly string[]): string | null {
	for (const name of names) {
		const value = row[name];
		if (typeof value === "string" && value !== "") return value;
	}
	return null;
}

export interface Triplet {
	index: number;
	comment: string;
	before: string;
	after: string;
}

/** Python triplets with all three texts; rows in another language are dropped. */
export function tripletsOf(page: unknown): { triplets: Triplet[]; total: number | null } {
	const parsed = rowsSchema.parse(page);
	const triplets: Triplet[] = [];
	for (const { row_idx, row } of parsed.rows) {
		const language = pick(row, ALIASES.language);
		if (language !== null && !/python|py/i.test(language)) continue;
		const comment = pick(row, ALIASES.comment);
		const before = pick(row, ALIASES.before);
		const after = pick(row, ALIASES.after);
		if (comment !== null && before !== null && after !== null)
			triplets.push({ index: row_idx, comment, before, after });
	}
	return { triplets, total: parsed.num_rows_total ?? null };
}

/** A matching triplet becomes a candidate positive (before) and a paired negative (after). */
export function itemsOf(triplet: Triplet): ExtraItem[] {
	const kind = commentKind(triplet.comment);
	if (kind === null) return [];
	const name = "hf-codereview";
	const pairId = extraId(name, String(triplet.index));
	const base = {
		source: "extra:hf-codereview",
		kind,
		pairId,
		hint: "review-comment keyword",
	} as const;
	return [
		{
			...base,
			id: extraId(name, String(triplet.index), "before"),
			role: "candidate-positive",
			text: triplet.before,
			meta: { row: String(triplet.index) },
		},
		{
			...base,
			id: extraId(name, String(triplet.index), "after"),
			role: "paired-negative",
			text: triplet.after,
			meta: { row: String(triplet.index) },
		},
	];
}

export type FetchFn = (
	url: string,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface HfResult {
	items: ExtraItem[];
	scanned: number;
	complete: boolean;
}

/** Page through the rows API until the dataset ends or `maxRows` is reached. */
export async function harvestHf(
	fetchFn: FetchFn,
	log: HostLog,
	maxRows: number,
): Promise<HfResult> {
	const items: ExtraItem[] = [];
	let offset = 0;
	while (offset < maxRows) {
		const url = `${ROWS_URL}?dataset=${encodeURIComponent(HF_DATASET)}&config=default&split=train&offset=${offset}&length=${PAGE}`;
		const response = await fetchFn(url).catch((cause: unknown) => {
			log.note("datasets-server.huggingface.co", false, String(cause));
			return null;
		});
		if (response === null || !response.ok) {
			if (response !== null)
				log.note("datasets-server.huggingface.co", false, `HTTP ${response.status}`);
			return { items, scanned: offset, complete: false };
		}
		const { triplets, total } = tripletsOf(await response.json());
		items.push(...triplets.flatMap(itemsOf));
		offset += PAGE;
		if (total !== null && offset >= total) {
			log.note("datasets-server.huggingface.co", true, `read ${total} rows`);
			return { items, scanned: total, complete: true };
		}
	}
	log.note("datasets-server.huggingface.co", true, `stopped at the ${maxRows}-row limit`);
	return { items, scanned: offset, complete: false };
}

export interface HfIdRow {
	id: string;
	kind: HarnessKind;
	role: string;
	pairId: string | null;
	sha256: string;
}

/** The only part of the HF pool that is committed: ids and content hashes. */
export const idRows = (items: readonly ExtraItem[]): HfIdRow[] =>
	items.map((i) => ({
		id: i.id,
		kind: i.kind,
		role: i.role,
		pairId: i.pairId,
		sha256: sha(i.text),
	}));
