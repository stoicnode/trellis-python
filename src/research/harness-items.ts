/**
 * Item loaders for the model harness (research only, read-only). Triage, band and packet come from
 * the real triage code (`triageRecordsIn`) and the Jev packet builder with the same masking, never
 * from the labels. Real-item paths come from the caller only: there is no default location, and
 * nothing here writes beside the files it reads.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Finding } from "../contract/index.ts";
import { buildPackets, type JevPacket, type Span } from "../review/jev/packet.ts";
import type { PartialShown } from "../review/jev/questions.ts";
import { partialShown, preambleCounts, triageSpans } from "../review/jev/triage-facts.ts";
import type { ReviewedFinding } from "../review/review.ts";
import { type TriageScan, triageRecordsIn } from "./aposd-triage.ts";
import {
	HARNESS_KINDS,
	type HarnessKind,
	type Item,
	type ItemMeta,
	type Pair,
	pairSchema,
	type View,
} from "./model-harness.ts";
import { parse } from "./violation-injectors.ts";

const FINDING_KIND: Record<HarnessKind, string> = {
	"shallow-module": "aposd.shallow-module",
	"exception-density": "aposd.exception-density",
};

export interface Unit {
	kind: HarnessKind;
	/** Path relative to the triaged root. */
	path: string;
	/** The class for shallow-module; modules are the unit of exception-density. */
	className?: string;
}

export interface ItemFields {
	id: string;
	source: ItemMeta["source"];
	label: ItemMeta["label"];
	pairId?: string;
	pairRole?: "violation" | "clean";
	holdout?: boolean;
}

export const unitOf = (kind: HarnessKind, path: string, className: string | null): Unit =>
	className === null ? { kind, path } : { kind, path, className };

const recordOf = (scan: TriageScan, unit: Unit) =>
	unit.kind === "shallow-module"
		? scan.shallow.find((r) => r.path === unit.path && r.className === unit.className)
		: scan.density.find((r) => r.path === unit.path);

/** The whole unit as a span: the class, or the whole module; used when triage kept no spans. */
async function unitSpan(root: string, unit: Unit): Promise<Span | null> {
	const text = await readFile(join(root, unit.path), "utf8").catch(() => null);
	if (text === null) return null;
	if (unit.kind === "exception-density")
		return { path: unit.path, from: 1, to: text.split("\n").length };
	const cls = parse(text)?.classes.find((c) => c.name === unit.className);
	return cls === undefined
		? null
		: { path: unit.path, from: cls.range.start.line, to: cls.range.end.line };
}

function reviewedOf(unit: Unit, line: number): ReviewedFinding {
	return {
		kind: FINDING_KIND[unit.kind],
		path: unit.path,
		line,
		ownerKey: null,
		summary: "",
		outcome: "ask-jev",
		rule: null,
		cost: null,
		demoted: null,
		trail: [],
		priority: 0,
	};
}

/** A finding-shaped carrier for the facts of an exempt unit, so the real preamble code reads them. */
function factsFinding(unit: Unit, facts: unknown): Finding {
	const key = unit.kind === "shallow-module" ? "shallowFacts" : "densityFacts";
	return {
		kind: FINDING_KIND[unit.kind],
		path: unit.path,
		range: { start: { line: 1 }, end: { line: 1 } },
		summary: "",
		facts: { [key]: facts },
	} as Finding;
}

/** Spans and the partial note to use in place of what triage chose (same policy for a pair). */
export interface SpanOverride {
	spans: Span[];
	partial: PartialShown | null;
}

interface Built {
	packet: JevPacket;
	spans: Span[];
	partial: PartialShown | null;
}

async function packetFor(
	root: string,
	unit: Unit,
	scan: TriageScan,
	preamble: boolean,
	override?: SpanOverride,
): Promise<Built | null> {
	const record = recordOf(scan, unit);
	const finding = record?.finding ?? null;
	const chosen = override?.spans ?? (finding === null ? [] : triageSpans(finding));
	const spans = chosen.length > 0 ? chosen : await unitSpan(root, unit).then((s) => (s ? [s] : []));
	const carrier = finding ?? (record === undefined ? null : factsFinding(unit, record.facts));
	const partial =
		override !== undefined ? override.partial : finding === null ? null : partialShown(finding);
	const built = await buildPackets(root, [reviewedOf(unit, spans[0]?.from ?? 1)], () => spans, {
		...(preamble && carrier !== null ? { preambleOf: () => preambleCounts(carrier) } : {}),
		partialOf: () => partial,
	});
	const packet = built.packets[0];
	return packet === undefined ? null : { packet, spans, partial };
}

const WHOLE_SHARE = 0.9;

/** `whole` when the packet shows (nearly) all of the unit and says nothing is left out. */
async function viewOf(root: string, unit: Unit, built: Built): Promise<View> {
	if (built.partial !== null) return "partial";
	const whole = await unitSpan(root, unit);
	if (whole === null) return "whole";
	const size = whole.to - whole.from + 1;
	const shown = built.spans.reduce(
		(sum, s) => sum + Math.max(0, Math.min(s.to, whole.to) - Math.max(s.from, whole.from) + 1),
		0,
	);
	return shown >= WHOLE_SHARE * size ? "whole" : "partial";
}

/** One item for `unit` under `root`, or null when its source cannot be read. */
export async function buildItem(
	root: string,
	scan: TriageScan,
	unit: Unit,
	fields: ItemFields,
	override?: SpanOverride,
): Promise<Item | null> {
	const on = await packetFor(root, unit, scan, true, override);
	const off = await packetFor(root, unit, scan, false, override);
	if (on === null || off === null) return null;
	const triage = recordOf(scan, unit)?.triage;
	return {
		...fields,
		kind: unit.kind,
		triage: triage?.band ?? "exempt",
		band:
			triage === undefined
				? "ineligible"
				: triage.band === "exempt"
					? (triage.reason ?? "exempt")
					: triage.bands.join("+"),
		holdout: fields.holdout ?? false,
		view: await viewOf(root, unit, on),
		packets: { on: on.packet, off: off.packet },
		spans: on.spans,
	};
}

/** The partial note of an item's packet, for a twin to reuse when it is rebuilt on aligned spans. */
export const partialOf = (item: Item): PartialShown | null => item.packets.on.partial;

/** Mark each pair whose two packets show different shares of their units as shape-confounded. */
export function markShape(pairs: readonly Pair[], items: readonly Item[]): Pair[] {
	const view = new Map(items.map((i) => [i.id, i.view]));
	return pairs.map((p) =>
		view.get(p.violation) === view.get(p.clean) ? p : { ...p, shapeConfounded: true },
	);
}

const devisedEntrySchema = z.object({
	id: z.string(),
	kind: z.enum(HARNESS_KINDS),
	file: z.string(),
	label: z.enum(["positive", "negative"]),
	unit: z.string(),
});

/** Items that could not be used, counted so a report can show how many were left out. */
export interface Skipped {
	/** Labelled `unsure`, so dropped. */
	unsure: number;
	/** Not re-locatable in the prepared sources (missing file, no class at the line, no owner). */
	unlocatable: number;
}

export interface Loaded {
	items: Item[];
	pairs: Pair[];
	skipped: Skipped;
}

export const noSkips = (): Skipped => ({ unsure: 0, unlocatable: 0 });

/** Check every pair names real items of the right label and kind; a typo is an error, not a gap. */
export function validatePairs(
	pairs: readonly Pair[],
	entries: readonly { id: string; kind: HarnessKind; label: "positive" | "negative" }[],
): void {
	const byId = new Map(entries.map((e) => [e.id, e]));
	for (const pair of pairs) {
		const violation = byId.get(pair.violation);
		const clean = byId.get(pair.clean);
		const where = `pairs.json ${pair.violation}/${pair.clean}`;
		if (violation === undefined) throw new Error(`${where}: unknown violation id`);
		if (clean === undefined) throw new Error(`${where}: unknown clean id`);
		if (violation.label !== "positive") throw new Error(`${where}: violation is not positive`);
		if (clean.label !== "negative") throw new Error(`${where}: clean is not negative`);
		if (violation.kind !== pair.kind || clean.kind !== pair.kind)
			throw new Error(`${where}: kinds do not match the pair`);
	}
}

/** The devised corpus with its contrasts (`pairs.json`, built from the corpus rationales). */
export async function loadDevised(dir: string): Promise<Loaded> {
	const entries = z
		.array(devisedEntrySchema)
		.parse(JSON.parse(await readFile(join(dir, "labels.json"), "utf8")));
	const pairs = z
		.array(pairSchema)
		.parse(JSON.parse(await readFile(join(dir, "pairs.json"), "utf8")));
	validatePairs(pairs, entries);
	const role = new Map<string, Pick<ItemFields, "pairId" | "pairRole">>();
	for (const [at, p] of pairs.entries()) {
		if (!role.has(p.violation))
			role.set(p.violation, { pairId: `pair-${at + 1}`, pairRole: "violation" });
		if (!role.has(p.clean)) role.set(p.clean, { pairId: `pair-${at + 1}`, pairRole: "clean" });
	}
	const scan = await triageRecordsIn(dir);
	const items: Item[] = [];
	for (const entry of entries) {
		const unit = unitOf(
			entry.kind,
			entry.file,
			entry.kind === "shallow-module" ? entry.unit : null,
		);
		const item = await buildItem(dir, scan, unit, {
			id: entry.id,
			source: "devised",
			label: entry.label === "positive" ? "yes" : "no",
			...role.get(entry.id),
		});
		if (item !== null) items.push(item);
	}
	const present = (p: Pair): boolean =>
		items.some((i) => i.id === p.violation) && items.some((i) => i.id === p.clean);
	// Different files, so no corresponding region exists: unequal shares are shape-confounded.
	return { items, pairs: markShape(pairs.filter(present), items), skipped: noSkips() };
}
