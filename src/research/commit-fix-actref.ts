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
	match: ["matchtype", "match", "matchkind"],
} as const;

/** ActRef's `match_type`: only a true positive or a false negative is a real refactoring label. */
const LABEL_MATCHES = new Set(["tp", "fn"]);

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

/** `owner/name`, a github URL (a commit URL too) with or without `.git`, or an https remote. */
export function toRemote(repo: string): string | null {
	const trimmed = repo
		.trim()
		.replace(/\/commits?\/[^/]*$/, "")
		.replace(/\/+$/, "");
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
	/** Rows left out because their `match_type` is not TP or FN (wrong detections, not labels). */
	ignored: number;
	/** Rows dropped as invalid, with the reason. */
	rejected: Array<{ row: number; reason: string }>;
}

/** The commit hash a GitHub commit URL names, when it names one. */
const hashOfUrl = (url: unknown): string | undefined =>
	typeof url === "string" ? url.match(/\/commits?\/([0-9a-fA-F]{7,40})\/?$/)?.[1] : undefined;

/**
 * Parse the file text (`.csv` by extension, else JSON) into validated entries. A row's repository
 * is the repository part of its `url` (a commit URL is fine) and its commit is `sha`, never the
 * hash inside the URL when the two differ. When the file has a `match_type` column only TP and FN
 * rows are labels; the refactoring types of a commit's rows are merged into one entry.
 */
export function readActRef(text: string, name: string): ActRefRead {
	const csv = name.toLowerCase().endsWith(".csv");
	const rows: Record<string, unknown>[] = csv ? parseCsv(text) : jsonRows(text.trim());
	const entries = new Map<string, ActRefEntry>();
	const rejected: ActRefRead["rejected"] = [];
	let ignored = 0;
	for (const [at, row] of rows.entries()) {
		const match = pick(row, "match");
		if (typeof match === "string" && !LABEL_MATCHES.has(match.trim().toLowerCase())) {
			ignored++;
			continue;
		}
		const repo = pick(row, "repo");
		const parsed = entrySchema.safeParse({
			repo,
			hash: pick(row, "hash") ?? hashOfUrl(repo),
			labels: pick(row, "labels"),
		});
		if (!parsed.success) {
			rejected.push({ row: at + 1, reason: parsed.error.issues[0]?.message ?? "invalid" });
			continue;
		}
		const key = `${parsed.data.id}@${parsed.data.hash}`;
		const seen = entries.get(key);
		entries.set(
			key,
			seen === undefined
				? parsed.data
				: { ...seen, labels: [...new Set([...seen.labels, ...parsed.data.labels])] },
		);
	}
	return { entries: [...entries.values()], ignored, rejected };
}
