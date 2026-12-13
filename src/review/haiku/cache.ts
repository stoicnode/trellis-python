/**
 * Response cache of the Haiku stage (`--haiku-cache <dir>`). One file per request, named by the
 * SHA-256 of everything the answer depends on: provider, model alias, rubric version, system
 * prompt and the masked request body (the file block and instruction). A file holds only the
 * verified findings and the dropped count of a request that finished: refusals, cut-offs,
 * failures and partial refills are never written. Findings are stored against the masked file
 * name (`file-1`), not the path, so the same content at another path is the same entry (no
 * churn between paths) and the file carries no path. The files hold quoted source lines and
 * explanations, never a key, a header or any other credential. A file that does not parse, whose
 * category is not one the request kind can produce, whose explanation is over the bound, or whose
 * quotes no longer verify against the source, reads as a miss. The directory is created 0700 and
 * the files 0600 (they hold source text); temporary files have a random name and are created
 * exclusively. The model id the provider reported is stored for the evidence, not for the key.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { HAIKU_CATEGORIES, type HaikuCategory } from "./categories.ts";
import { type HaikuFinding, locateQuote } from "./verify.ts";

/** Longest explanation a cache file may hold (and the longest the stage will write). */
export const MAX_EXPLANATION = 2_000;

const entrySchema = z.object({
	version: z.literal(2),
	found: z.array(
		z.object({
			category: z.enum(HAIKU_CATEGORIES),
			file: z.string().regex(/^file-\d+$/),
			line: z.number().int().positive(),
			quote: z.string().min(1),
			explanation: z.string().min(1).max(MAX_EXPLANATION),
		}),
	),
	dropped: z.number().int().nonnegative(),
	models: z.array(z.string().max(200)).max(8).default([]),
});

export interface CacheEntry {
	found: HaikuFinding[];
	dropped: number;
	/** Model id(s) the provider reported when the entry was made. */
	models: string[];
}

/** The request's files by masked name (`file-1`), with the real path and the source text. */
export type CacheFiles = ReadonlyMap<string, { path: string; source: string }>;

export interface CacheKeyParts {
	provider: string;
	model: string;
	rubric: string;
	system: string;
	files: string;
	instruction: string;
}

export const cacheKey = (parts: CacheKeyParts): string =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

/** The categories a request of this kind can legitimately produce. */
export function allowedCategories(kind: "pair" | "sweep" | "unflagged"): readonly HaikuCategory[] {
	return kind === "pair" ? ["information-leakage"] : HAIKU_CATEGORIES;
}

/** The cached result when it parses and every quote still verifies in `files`; else null. */
export async function readCache(
	dir: string,
	key: string,
	files: CacheFiles,
	kind: "pair" | "sweep" | "unflagged",
): Promise<CacheEntry | null> {
	try {
		const parsed = entrySchema.safeParse(
			JSON.parse(await readFile(join(dir, `${key}.json`), "utf8")),
		);
		if (!parsed.success) return null;
		const allowed = allowedCategories(kind);
		const found: HaikuFinding[] = [];
		for (const f of parsed.data.found) {
			const file = files.get(f.file);
			if (file === undefined || !allowed.includes(f.category)) return null;
			if (locateQuote(file.source, f.quote) !== f.line) return null;
			found.push({
				category: f.category,
				path: file.path,
				line: f.line,
				quote: f.quote,
				explanation: f.explanation,
			});
		}
		return { found, dropped: parsed.data.dropped, models: parsed.data.models };
	} catch {
		return null;
	}
}

/** Writes the entry; a finding whose path is not one of `files` is a caller bug and throws. */
export async function writeCache(
	dir: string,
	key: string,
	entry: CacheEntry,
	files: CacheFiles,
): Promise<void> {
	const names = new Map([...files].map(([name, f]) => [f.path, name]));
	const found = entry.found.map((f) => {
		const file = names.get(f.path);
		if (file === undefined) throw new Error(`cache entry for an unknown file ${f.path}`);
		return {
			category: f.category,
			file,
			line: f.line,
			quote: f.quote,
			explanation: f.explanation,
		};
	});
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const target = join(dir, `${key}.json`);
	const temp = `${target}.${randomBytes(8).toString("hex")}.tmp`;
	const body = JSON.stringify({ version: 2, found, dropped: entry.dropped, models: entry.models });
	await writeFile(temp, body, { flag: "wx", mode: 0o600 });
	await rename(temp, target);
}
