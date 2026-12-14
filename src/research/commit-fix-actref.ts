/**
 * Reader for an ActRef-style input file (research only): a list of commits with a repository, a
 * commit hash and optional refactoring type labels, as JSON, JSON Lines or CSV. Column names are
 * matched loosely (case and punctuation ignored, several aliases). ActRef itself is fetched by the
 * operator; nothing here downloads it. Every entry is validated before it reaches git.
 */

import { z } from "zod";
import { commitSchema, remoteSchema } from "./survival-fetch.ts";

export interface ActRefEntry {
	/** Canonical `https://github.com/<owner>/<name>.git` remote. */
	remote: string;
	/** Repository id for a clone directory (`owner-name`, lowercased). */
	id: string;
	hash: string;
	/** The refactoring types the dataset gives (empty when it gives none). */
	labels: string[];
}

const ALIASES = {
	repo: ["repo", "repository", "repourl", "url", "project", "giturl", "gitrepository", "reponame"],
	hash: ["commit", "hash", "sha", "commithash", "commitid", "commitsha", "revision"],
	labels: [
		"refactoringtype",
		"refactoringtypes",
		"refactorings",
		"refactoring",
		"types",
		"type",
		"labels",
		"label",
	],
} as const;

const squash = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The first value among the aliases of a field, keys compared loosely. */
function pick(row: Record<string, unknown>, field: keyof typeof ALIASES): unknown {
	const keys = new Map(Object.keys(row).map((k) => [squash(k), k] as const));
	for (const alias of ALIASES[field]) {
		const key = keys.get(alias);
		if (key !== undefined) return row[key];
	}
	return undefined;
}

const labelsSchema = z
	.union([
		z.string(),
		z.array(z.union([z.string(), z.object({ type: z.string() }).transform((o) => o.type)])),
	])
	.nullish()
	.transform((value): string[] => {
		const raw = typeof value === "string" ? value.split(/[;|,]/) : (value ?? []);
		return [...new Set(raw.map((l) => l.trim()).filter((l) => l !== ""))];
	});

/** `owner/name`, a github URL with or without `.git`, or an `git@`-free https remote. */
export function toRemote(repo: string): string | null {
	const trimmed = repo.trim().replace(/\/+$/, "");
	const url = /^[\w.-]+\/[\w.-]+$/.test(trimmed) ? `https://github.com/${trimmed}` : trimmed;
	const withGit = url.endsWith(".git") ? url : `${url}.git`;
	return remoteSchema.safeParse(withGit).success ? withGit : null;
}

const entrySchema = z
	.object({ repo: z.string(), hash: z.string(), labels: labelsSchema })
	.transform((row, ctx): ActRefEntry => {
		const remote = toRemote(row.repo);
		const hash = row.hash.trim().toLowerCase();
		if (remote === null || !commitSchema.safeParse(hash).success) {
			ctx.addIssue({ code: "custom", message: "repository or commit hash is not allowed" });
			return z.NEVER;
		}
		const [owner, name] = remote
			.replace(/^https:\/\/github\.com\//, "")
			.replace(/\.git$/, "")
			.split("/");
		return { remote, id: `${owner}-${name}`.toLowerCase(), hash, labels: row.labels };
	});

const CSV_FIELD = /("(?:[^"]|"")*"|[^,\r\n]*)(,|\r\n|\n|\r|$)/y;

/** RFC 4180 CSV into rows keyed by the header line (quotes, doubled quotes, embedded newlines). */
export function parseCsv(text: string): Record<string, string>[] {
	const rows: string[][] = [];
	let row: string[] = [];
	for (let at = 0; at < text.length; ) {
		CSV_FIELD.lastIndex = at;
		const m = CSV_FIELD.exec(text);
		if (m === null) break;
		const raw = m[1] ?? "";
		row.push(raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw);
		if (m[2] !== ",") {
			rows.push(row);
			row = [];
		}
		at = CSV_FIELD.lastIndex;
		if (m[0] === "") break;
	}
	const [header = [], ...body] = rows.filter((r) => r.some((c) => c.trim() !== ""));
	return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ""])));
}

/** JSON: an array of rows, an object holding one (`commits`, `data`, ...), or JSON Lines. */
function jsonRows(text: string): Record<string, unknown>[] {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return text
			.split("\n")
			.filter((l) => l.trim() !== "")
			.map((l) => JSON.parse(l) as Record<string, unknown>);
	}
	const found = Array.isArray(value)
		? value
		: Object.values(z.record(z.string(), z.unknown()).parse(value)).find(Array.isArray);
	return z.array(z.record(z.string(), z.unknown())).parse(found);
}

export interface ActRefRead {
	entries: ActRefEntry[];
	/** Rows dropped as invalid, with the reason. */
	rejected: Array<{ row: number; reason: string }>;
}

/** Parse the file text (`.csv` by extension or leading header, else JSON) into validated entries. */
export function readActRef(text: string, name: string): ActRefRead {
	const csv = name.toLowerCase().endsWith(".csv");
	const rows: Record<string, unknown>[] = csv ? parseCsv(text) : jsonRows(text.trim());
	const entries: ActRefEntry[] = [];
	const rejected: ActRefRead["rejected"] = [];
	const seen = new Set<string>();
	for (const [at, row] of rows.entries()) {
		const parsed = entrySchema.safeParse({
			repo: pick(row, "repo"),
			hash: pick(row, "hash"),
			labels: pick(row, "labels"),
		});
		const key = parsed.success ? `${parsed.data.id}@${parsed.data.hash}` : "";
		if (!parsed.success)
			rejected.push({ row: at + 1, reason: parsed.error.issues[0]?.message ?? "invalid" });
		else if (!seen.has(key)) {
			seen.add(key);
			entries.push(parsed.data);
		}
	}
	return { entries, rejected };
}
