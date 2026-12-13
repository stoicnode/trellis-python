/**
 * Real gold-set items for the model harness (research only, read-only). The label and key paths
 * come from the caller; there is no default location for them. Items are
 * re-located by candidate id under the prepared checkouts, so triage and packets are rebuilt from
 * source. Held-out items load only with `includeHoldout`.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { type TriageScan, triageRecordsIn } from "./aposd-triage.ts";
import { keyFileSchema, labelFileSchema } from "./gold-sampling.ts";
import { buildItem, type Loaded, noSkips, unitOf } from "./harness-items.ts";
import { HARNESS_KINDS, type HarnessKind, type Item } from "./model-harness.ts";
import { parse } from "./violation-injectors.ts";

export interface RealOptions {
	labelsPath: string;
	keyPath: string;
	preparedRoot: string;
	/** The calibration manifest, which names each repository's scope directory. */
	manifestPath: string;
	includeHoldout: boolean;
}

export const manifestSchema = z.object({
	repositories: z.array(
		z.object({ id: z.string(), scopes: z.array(z.object({ path: z.string() })) }),
	),
});

/** `repository:path:startLine[:kind[:focus]]` as written by the gold-set sampler. */
export function parseCandidate(id: string): {
	repository: string;
	path: string;
	startLine: number;
} {
	const [repository, path, start] = id.split(":");
	if (repository === undefined || path === undefined || !/^\d+$/.test(start ?? ""))
		throw new Error(`unreadable candidate id: ${id}`);
	return { repository, path, startLine: Number(start) };
}

/** The class that starts at `startLine` (the sampler may start the span at its decorators). */
export async function classAt(file: string, startLine: number): Promise<string | null> {
	const text = await readFile(file, "utf8").catch(() => null);
	const classes = text === null ? [] : (parse(text)?.classes ?? []);
	const near = classes
		.filter((c) => c.range.start.line >= startLine && c.range.start.line <= startLine + 12)
		.sort((a, b) => a.range.start.line - b.range.start.line);
	return near[0]?.name ?? null;
}

export interface Located {
	root: string;
	path: string;
	startLine: number;
}

/** The scope directory under the prepared checkouts that holds `path` of `repository`. */
export function locateIn(
	preparedRoot: string,
	manifest: z.infer<typeof manifestSchema>,
	candidate: { repository: string; path: string; startLine: number },
): Located | null {
	const scope = manifest.repositories
		.find((r) => r.id === candidate.repository)
		?.scopes.find((s) => candidate.path.startsWith(`${s.path}/`));
	if (scope === undefined) return null;
	const repo = resolve(preparedRoot, candidate.repository);
	const root = resolve(repo, scope.path);
	const local = relative(repo, root);
	if (local.startsWith("..") || isAbsolute(local)) throw new Error("scope escapes its repository");
	return {
		root,
		path: candidate.path.slice(scope.path.length + 1),
		startLine: candidate.startLine,
	};
}

function locate(
	options: RealOptions,
	manifest: z.infer<typeof manifestSchema>,
	candidateId: string,
): Located | null {
	return locateIn(options.preparedRoot, manifest, parseCandidate(candidateId));
}

const kindOf = (candidateKind: string): HarnessKind | undefined =>
	HARNESS_KINDS.find((k) => `aposd.${k}` === candidateKind);

interface Context {
	options: RealOptions;
	manifest: z.infer<typeof manifestSchema>;
	scans: Map<string, TriageScan>;
}

async function realItem(
	ctx: Context,
	entry: z.infer<typeof keyFileSchema>["items"][number],
	answer: "yes" | "no",
): Promise<Item | null> {
	const kind = kindOf(entry.kind);
	const where = kind === undefined ? null : locate(ctx.options, ctx.manifest, entry.candidateId);
	if (kind === undefined || where === null) return null;
	const className =
		kind === "shallow-module" ? await classAt(join(where.root, where.path), where.startLine) : null;
	if (kind === "shallow-module" && className === null) return null;
	const scan = ctx.scans.get(where.root) ?? (await triageRecordsIn(where.root));
	ctx.scans.set(where.root, scan);
	// The class found at the line must be one triage knows by that name in that file.
	if (
		kind === "shallow-module" &&
		!scan.shallow.some((r) => r.path === where.path && r.className === className)
	)
		return null;
	return buildItem(where.root, scan, unitOf(kind, where.path, className), {
		id: `real:${entry.blindId}`,
		source: "real",
		label: answer,
		holdout: entry.holdout,
	});
}

/** Real items from a filled label file and its key; only yes/no-labelled units of the two kinds. */
export async function loadReal(options: RealOptions): Promise<Loaded> {
	const labels = labelFileSchema.parse(JSON.parse(await readFile(options.labelsPath, "utf8")));
	const key = keyFileSchema.parse(JSON.parse(await readFile(options.keyPath, "utf8")));
	const manifest = manifestSchema.parse(JSON.parse(await readFile(options.manifestPath, "utf8")));
	const answers = new Map(labels.items.map((i) => [i.blindId, i.label]));
	const ctx: Context = { options, manifest, scans: new Map() };
	const items: Item[] = [];
	const skipped = noSkips();
	for (const entry of key.items) {
		const answer = answers.get(entry.blindId);
		if (answer === "unsure") skipped.unsure += 1;
		if (answer !== "yes" && answer !== "no") continue;
		if (entry.holdout && !options.includeHoldout) continue;
		const item = await realItem(ctx, entry, answer);
		if (item === null) skipped.unlocatable += 1;
		else items.push(item);
	}
	return { items, pairs: [], skipped };
}
