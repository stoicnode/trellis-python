/**
 * Injected-pair items for the model harness (research only): each fixture file with the two
 * mid-band injectors applied, paired with the unmodified unit. Fixtures are only read; the injected
 * source goes to a temporary copy that is removed afterwards.
 */
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { discoverSourceInventory } from "../discovery/index.ts";
import type { Span } from "../review/jev/packet.ts";
import { type TriageScan, triageRecordsIn } from "./aposd-triage.ts";
import {
	buildItem,
	type Loaded,
	markShape,
	noSkips,
	partialOf,
	type Unit,
	unitOf,
} from "./harness-items.ts";
import type { HarnessKind, Item } from "./model-harness.ts";
import { parse } from "./violation-injectors.ts";
import { TRIAGE_INJECTORS, type TriageInjection } from "./violation-injectors-triage.ts";

async function productionPython(root: string): Promise<string[]> {
	const inventory = await discoverSourceInventory(root);
	return inventory.files
		.filter((f) => f.language === "python" && f.sourceSet === "production")
		.map((f) => f.path)
		.sort();
}

interface Site {
	pkg: string;
	file: string;
	scan: TriageScan;
}

const unitFor = (site: Site, kind: HarnessKind, u: TriageInjection["unit"]): Unit =>
	unitOf(kind, site.file, u.type === "class" ? u.name : null);

/**
 * The region of the unmodified source that corresponds to what a violation packet shows: the same
 * top-level functions, found by name. Null when a shown span lies in no function or the clean
 * source has none of them (the pair is then shape-confounded).
 */
export function correspondingSpans(
	shown: readonly Span[],
	modified: string,
	original: string,
	path: string,
): Span[] | null {
	const after = parse(modified)?.callables.filter((fn) => fn.parentCallable === null) ?? [];
	const before = parse(original)?.callables.filter((fn) => fn.parentCallable === null) ?? [];
	const out = new Map<string, Span>();
	for (const span of shown) {
		const fn = after.find((f) => f.range.start.line <= span.to && f.range.end.line >= span.from);
		const twin = fn === undefined ? undefined : before.find((f) => f.name === fn.name);
		if (twin === undefined) return null;
		out.set(twin.name, { path, from: twin.range.start.line, to: twin.range.end.line });
	}
	return out.size === 0 ? null : [...out.values()].sort((a, b) => a.from - b.from);
}

/** The injected item and the clean item (null when this clean unit was already added). */
async function pairItems(
	site: Site,
	injection: TriageInjection,
	ids: { violation: string; clean: string; pair: string },
	cleanSeen: boolean,
): Promise<{ violation: Item | null; clean: Item | null }> {
	const kind: HarnessKind =
		injection.kind === "aposd.shallow-module" ? "shallow-module" : "exception-density";
	const root = await mkdtemp(join(tmpdir(), "trellis-harness-"));
	try {
		await cp(site.pkg, root, { recursive: true });
		await writeFile(join(root, site.file), injection.source);
		const scan = await triageRecordsIn(root);
		const violation = await buildItem(root, scan, unitFor(site, kind, injection.unit), {
			id: ids.violation,
			source: "injected",
			label: "yes",
			pairId: ids.pair,
			pairRole: "violation",
		});
		if (violation === null) return { violation, clean: null };
		const cleanFields = {
			id: ids.clean,
			source: "injected",
			label: "no",
			pairId: ids.pair,
			pairRole: "clean",
		} as const;
		const cleanUnit = unitFor(site, kind, injection.clean);
		if (violation.view === "partial" && kind === "exception-density") {
			// Same span policy on both sides: the clean twin shows the same functions, unmodified.
			const aligned = correspondingSpans(
				violation.spans ?? [],
				injection.source,
				await readFile(join(site.pkg, site.file), "utf8"),
				site.file,
			);
			if (aligned !== null)
				return {
					violation,
					clean: await buildItem(site.pkg, site.scan, cleanUnit, cleanFields, {
						spans: aligned,
						partial: partialOf(violation),
					}),
				};
		}
		const clean = cleanSeen ? null : await buildItem(site.pkg, site.scan, cleanUnit, cleanFields);
		return { violation, clean };
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

async function siteLoad(site: Site, seeds: readonly string[], seen: Set<string>): Promise<Loaded> {
	const source = await readFile(join(site.pkg, site.file), "utf8");
	const stem = `${basename(site.pkg)}/${site.file}`;
	const out: Loaded = { items: [], pairs: [], skipped: noSkips() };
	for (const [injector, inject] of Object.entries(TRIAGE_INJECTORS))
		for (const seed of seeds) {
			const injection = inject(source, seed);
			if (injection === null) continue;
			const pair = `inj:${stem}:${injector}:${seed}`;
			const ids = {
				pair,
				violation: `${pair}:violation`,
				// A module clean twin is per contrast: its region follows the injection's functions.
				clean:
					injection.clean.type === "module"
						? `${pair}:clean`
						: `inj:${stem}:${injection.clean.type}:${injection.clean.name}:clean`,
			};
			const made = await pairItems(site, injection, ids, seen.has(ids.clean));
			if (made.violation === null) continue;
			seen.add(ids.clean);
			out.items.push(made.violation, ...(made.clean === null ? [] : [made.clean]));
			out.pairs.push({
				violation: ids.violation,
				clean: ids.clean,
				kind: made.violation.kind,
				basis: `${injector} on ${stem}`,
			});
		}
	return out;
}

/** Injected pairs over every package under `fixturesDir`, one injection per injector and seed. */
export async function loadInjected(fixturesDir: string, seeds: readonly string[]): Promise<Loaded> {
	const out: Loaded = { items: [], pairs: [], skipped: noSkips() };
	const packages = (await readdir(fixturesDir, { withFileTypes: true })).filter((e) =>
		e.isDirectory(),
	);
	for (const entry of packages.sort((a, b) => (a.name < b.name ? -1 : 1))) {
		const pkg = join(fixturesDir, entry.name);
		const scan = await triageRecordsIn(pkg);
		const seen = new Set<string>();
		for (const file of await productionPython(pkg)) {
			const part = await siteLoad({ pkg, file, scan }, seeds, seen);
			out.items.push(...part.items);
			out.pairs.push(...part.pairs);
		}
	}
	return { ...out, pairs: markShape(out.pairs, out.items) };
}
