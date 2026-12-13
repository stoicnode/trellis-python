/**
 * Routed-band items with real labels (research only, read-only). The routed band holds no `no`
 * labels in the devised corpus, so end-to-end and accuracy need real negatives: a jury labels the
 * units triage routes to a model, blind to band and to every count. {@link dumpRouted} writes the
 * blind items plus a separate key; {@link loadRoutedReal} reads the owner-supplied labels back,
 * re-locates each unit under the prepared checkouts and builds its packet via the real triage and
 * packet path. Nothing here has a default path; nothing is written beside the files it reads.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { triageRecordsIn } from "./aposd-triage.ts";
import { GOLD_QUESTIONS } from "./gold-sampling.ts";
import { buildItem, type Loaded, noSkips, unitOf } from "./harness-items.ts";
import { locateIn, manifestSchema } from "./harness-items-real.ts";
import { HARNESS_KINDS, type HarnessKind, type Item } from "./model-harness.ts";
import { parse } from "./violation-injectors.ts";

const kindSchema = z
	.string()
	.transform((k) => (k.startsWith("aposd.") ? k.slice("aposd.".length) : k))
	.pipe(z.enum(HARNESS_KINDS));

export const routedEntrySchema = z.strictObject({
	id: z.string().min(1),
	kind: kindSchema,
	repo: z.string().min(1),
	path: z.string().min(1),
	line: z.number().int().positive(),
	label: z.enum(["yes", "no", "unsure"]),
});
export type RoutedEntry = z.infer<typeof routedEntrySchema>;

/** Stable id of a unit: a hash of `repo:path:line:kind`, so jurors see nothing about the unit. */
export const routedId = (repo: string, path: string, line: number, kind: HarnessKind): string =>
	createHash("sha256").update(`${repo}:${path}:${line}:${kind}`).digest("hex").slice(0, 16);

/** The line a class starts at, or null when `file` has no class by that name. */
async function classLine(file: string, name: string): Promise<number | null> {
	const text = await readFile(file, "utf8").catch(() => null);
	const found = text === null ? undefined : parse(text)?.classes.find((c) => c.name === name);
	return found?.range.start.line ?? null;
}

async function classNameAt(file: string, line: number): Promise<string | null> {
	const text = await readFile(file, "utf8").catch(() => null);
	const found =
		text === null ? undefined : parse(text)?.classes.find((c) => c.range.start.line === line);
	return found?.name ?? null;
}

export interface RoutedOptions {
	routedPath: string;
	preparedRoot: string;
	manifestPath: string;
}

async function manifestOf(path: string): Promise<z.infer<typeof manifestSchema>> {
	return manifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

/** Items from an owner-supplied routed label list; `unsure` and unlocatable units are counted. */
export async function loadRoutedReal(options: RoutedOptions): Promise<Loaded> {
	const entries = z
		.array(routedEntrySchema)
		.parse(JSON.parse(await readFile(options.routedPath, "utf8")));
	const manifest = await manifestOf(options.manifestPath);
	const scans = new Map<string, Awaited<ReturnType<typeof triageRecordsIn>>>();
	const items: Item[] = [];
	const skipped = noSkips();
	for (const entry of entries) {
		if (entry.label === "unsure") {
			skipped.unsure += 1;
			continue;
		}
		const item = await routedItem(entry, options, manifest, scans);
		if (item === null) skipped.unlocatable += 1;
		else items.push(item);
	}
	return { items, pairs: [], skipped };
}

async function routedItem(
	entry: RoutedEntry,
	options: RoutedOptions,
	manifest: z.infer<typeof manifestSchema>,
	scans: Map<string, Awaited<ReturnType<typeof triageRecordsIn>>>,
): Promise<Item | null> {
	if (
		entry.label === "unsure" ||
		entry.id !== routedId(entry.repo, entry.path, entry.line, entry.kind)
	)
		return null;
	const where = locateIn(options.preparedRoot, manifest, {
		repository: entry.repo,
		path: entry.path,
		startLine: entry.line,
	});
	if (where === null) return null;
	const file = join(where.root, where.path);
	const className = entry.kind === "shallow-module" ? await classNameAt(file, entry.line) : null;
	if (entry.kind === "shallow-module" ? className === null : entry.line !== 1) return null;
	const scan = scans.get(where.root) ?? (await triageRecordsIn(where.root));
	scans.set(where.root, scan);
	const known =
		entry.kind === "shallow-module"
			? scan.shallow.some((r) => r.path === where.path && r.className === className)
			: scan.density.some((r) => r.path === where.path);
	if (!known) return null;
	return buildItem(where.root, scan, unitOf(entry.kind, where.path, className), {
		id: `routed:${entry.id}`,
		source: "routed-real",
		label: entry.label,
	});
}

export interface BlindItem {
	id: string;
	kind: HarnessKind;
	question: string;
	/** The exact masked packet text the Jev stage would send, nothing else. */
	excerpt: string;
}

export interface KeyItem {
	id: string;
	repo: string;
	path: string;
	line: number;
	kind: HarnessKind;
	band: string;
}

const exists = (path: string): Promise<boolean> =>
	stat(path).then(
		(s) => s.isDirectory(),
		() => false,
	);

/** Blind items and key rows for the routed units of one scope directory. */
async function dumpScope(
	repo: string,
	scopePath: string,
	root: string,
): Promise<{ blind: BlindItem[]; key: KeyItem[] }> {
	const scan = await triageRecordsIn(root);
	const routed = [
		...scan.shallow.map((r) => ({ kind: "shallow-module" as const, ...r })),
		...scan.density.map((r) => ({ kind: "exception-density" as const, ...r, className: null })),
	].filter((r) => r.triage.band === "needs-model");
	const blind: BlindItem[] = [];
	const key: KeyItem[] = [];
	for (const record of routed) {
		const line =
			record.className === null ? 1 : await classLine(join(root, record.path), record.className);
		const item =
			line === null
				? null
				: await buildItem(root, scan, unitOf(record.kind, record.path, record.className), {
						id: "x",
						source: "routed-real",
						label: null,
					});
		if (line === null || item === null) continue;
		const path = `${scopePath}/${record.path}`;
		const id = routedId(repo, path, line, record.kind);
		const excerpt = item.packets.off.record.excerpts.flatMap((e) => [`--- ${e.file}`, e.text]);
		blind.push({
			id,
			kind: record.kind,
			question: GOLD_QUESTIONS[`aposd.${record.kind}`],
			excerpt: excerpt.join("\n"),
		});
		key.push({ id, repo, path, line, kind: record.kind, band: record.triage.bands.join("+") });
	}
	return { blind, key };
}

/** Blind items for a jury and the key to join their labels back, for every routed unit found. */
export async function dumpRouted(
	preparedRoot: string,
	manifestPath: string,
): Promise<{ blind: BlindItem[]; key: KeyItem[] }> {
	const manifest = await manifestOf(manifestPath);
	const blind: BlindItem[] = [];
	const key: KeyItem[] = [];
	for (const repository of manifest.repositories)
		for (const scope of repository.scopes) {
			const root = join(preparedRoot, repository.id, scope.path);
			if (!(await exists(root))) continue;
			const part = await dumpScope(repository.id, scope.path, root);
			blind.push(...part.blind);
			key.push(...part.key);
		}
	const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
	return { blind: blind.sort(byId), key: key.sort(byId) };
}
