/**
 * Packet builder: one packet per `ask-jev` finding holding the code of the flagged
 * unit itself (the finding's own line span; each chain function for a pass-through
 * variable; each clone member at the clone's lines; the spans triage chose). Packets
 * carry no detector summary and no real paths (files are named `file-1`, `file-2`).
 * Triaged kinds may add a neutral preamble of computed counts to the question (switchable;
 * the counts are part of the packet identity), never a verdict. A pass-through-variable question
 * also names the flagged parameter: that is a deliberate departure from "no detector text" (the
 * name is a detector fact, kept only when it occurs as a word in the first excerpt, else the
 * generic question is asked); the v5 wording has not been re-evaluated against Liquid yet and
 * is to be measured in the live pass. An excerpt that had to be
 * cut marks the packet truncated, and the stage answers `uncertain` for it without asking
 * the model. The decision cap applies to sendable triaged packets only ({@link withinCap}).
 */
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { ReviewedFinding } from "../review.ts";
import {
	DEFAULT_MAX_DECISION_PACKETS,
	isTriagedKind,
	JEV_MODEL,
	JEV_RUBRIC_VERSION,
	jevQuestionsFor,
	type PartialShown,
	type PreambleCounts,
} from "./questions.ts";

export const PACKET_LIMITS = { excerptChars: 6000, maxSpans: 4 } as const;

export interface Span {
	path: string;
	from: number;
	to: number;
}

/** What is sent: masked and free of detector conclusions. */
export interface JevRecord {
	id: string;
	excerpts: { file: string; text: string }[];
}

export interface JevPacket {
	id: string;
	kind: string;
	/** Real location, kept locally for reporting; never sent. */
	path: string;
	line: number;
	truncated: boolean;
	record: JevRecord;
	/** Computed counts stated in the question's preamble, or null when none is sent. */
	preamble: PreambleCounts | null;
	/** The parameter a pass-through-variable question names (an identifier); null for other kinds. */
	subject: string | null;
	/** How much of the unit the excerpts show, stated in the question; null when all of it. */
	partial: PartialShown | null;
	/** Ask order within its kind when the cap applies: higher is asked first. */
	priority: number;
}

export interface PacketOptions {
	/** Counts for the neutral question preamble; omit to ask on the code alone. */
	preambleOf?: (finding: ReviewedFinding) => PreambleCounts | null;
	/** Order within a kind for the cap: higher is asked first. */
	priorityOf?: (finding: ReviewedFinding) => number;
	/** How much of the unit the finding's spans show. */
	partialOf?: (finding: ReviewedFinding) => PartialShown | null;
	/** The parameter under judgment for a pass-through-variable finding. */
	subjectOf?: (finding: ReviewedFinding) => string | null;
	/** Most triaged packets asked per run (default {@link DEFAULT_MAX_DECISION_PACKETS}). */
	maxPackets?: number;
}

async function insideRoot(root: string, path: string): Promise<string | null> {
	const full = resolve(root, path);
	const rel = relative(root, full);
	if (isAbsolute(path) || rel.startsWith("..") || rel === "") return null;
	try {
		const real = await realpath(full);
		const back = relative(await realpath(root), real);
		return back.startsWith("..") || isAbsolute(back) ? null : real;
	} catch {
		return null;
	}
}

async function excerpt(
	root: string,
	span: Span,
): Promise<{ text: string; truncated: boolean } | null> {
	const full = await insideRoot(root, span.path);
	if (full === null) return null;
	let text: string;
	try {
		text = await readFile(full, "utf8");
	} catch {
		return null;
	}
	const lines = text.split("\n");
	const body = lines.slice(Math.max(0, span.from - 1), span.to).join("\n");
	return {
		text: body.slice(0, PACKET_LIMITS.excerptChars),
		truncated: body.length > PACKET_LIMITS.excerptChars,
	};
}

/** Hash of everything a verdict depends on: model, rubric, kind and the masked excerpts. */
export function packetId(
	kind: string,
	excerpts: JevRecord["excerpts"],
	preamble: PreambleCounts | null = null,
	partial: PartialShown | null = null,
	subject: string | null = null,
): string {
	const base = [JEV_MODEL, JEV_RUBRIC_VERSION, kind, excerpts];
	const extra = partial === null ? [preamble] : [preamble, partial];
	const tail = subject === null ? [] : [{ subject }];
	return createHash("sha256")
		.update(
			JSON.stringify(
				preamble === null && partial === null && subject === null
					? base
					: [...base, ...extra, ...tail],
			),
		)
		.digest("hex")
		.slice(0, 24);
}

/** The flagged parameter's name, kept only when it occurs as a whole word in the first excerpt. */
function presentSubject(subject: string | null, parts: JevRecord["excerpts"]): string | null {
	const first = parts[0]?.text;
	if (subject === null || first === undefined) return null;
	const escaped = subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`).test(first) ? subject : null;
}

/** The masked excerpts of a finding's spans, marked truncated when anything was cut or dropped. */
async function excerpts(
	root: string,
	spans: readonly Span[],
): Promise<{ parts: JevRecord["excerpts"]; truncated: boolean }> {
	let truncated = spans.length > PACKET_LIMITS.maxSpans;
	const parts: JevRecord["excerpts"] = [];
	for (const span of spans.slice(0, PACKET_LIMITS.maxSpans)) {
		const part = await excerpt(root, span);
		if (part === null) continue;
		truncated ||= part.truncated;
		parts.push({ file: `file-${parts.length + 1}`, text: part.text });
	}
	return { parts, truncated };
}

/** Packets for the findings the rule table sent to Jev; kinds without a question are listed as skipped. */
export async function buildPackets(
	root: string,
	findings: readonly ReviewedFinding[],
	spansOf: (finding: ReviewedFinding) => readonly Span[],
	options: PacketOptions = {},
): Promise<{ packets: JevPacket[]; skipped: string[] }> {
	const built: JevPacket[] = [];
	const skipped: string[] = [];
	const seen = new Set<string>();
	for (const finding of findings.filter((f) => f.outcome === "ask-jev")) {
		const where = `${finding.path}:${finding.line}`;
		if (jevQuestionsFor(finding.kind) === null) {
			skipped.push(`${where} (${finding.kind} has no Jev question)`);
			continue;
		}
		const { parts, truncated } = await excerpts(root, spansOf(finding));
		if (parts.length === 0) {
			skipped.push(`${where} (source not readable)`);
			continue;
		}
		const preamble = options.preambleOf?.(finding) ?? null;
		const partial = options.partialOf?.(finding) ?? null;
		const subject = presentSubject(options.subjectOf?.(finding) ?? null, parts);
		const id = packetId(finding.kind, parts, preamble, partial, subject);
		if (seen.has(id)) continue;
		seen.add(id);
		built.push({
			id,
			kind: finding.kind,
			path: finding.path,
			line: finding.line,
			truncated,
			record: { id, excerpts: parts },
			preamble,
			subject,
			partial,
			priority: options.priorityOf?.(finding) ?? 0,
		});
	}
	return { packets: built, skipped };
}

/**
 * Split packets into those asked and those over the cap. The cap covers only triaged kinds, and of
 * those only packets that would spend a request: truncated packets (never sent) and cached ones
 * (already answered) do not count. Each kind is ranked by its own priority and the kinds are
 * interleaved, so one kind's larger numbers cannot crowd the other out.
 */
export function withinCap(
	packets: readonly JevPacket[],
	cached: ReadonlySet<string>,
	max: number = DEFAULT_MAX_DECISION_PACKETS,
): { asked: JevPacket[]; overCap: JevPacket[] } {
	const spends = (p: JevPacket): boolean =>
		isTriagedKind(p.kind) && !p.truncated && !cached.has(p.id);
	const lanes = new Map<string, JevPacket[]>();
	for (const packet of packets.filter(spends))
		lanes.set(packet.kind, [...(lanes.get(packet.kind) ?? []), packet]);
	const ranked = [...lanes.keys()].sort().map((kind) =>
		(lanes.get(kind) ?? [])
			.map((p, at) => ({ p, at }))
			.sort((a, b) => b.p.priority - a.p.priority || a.at - b.at)
			.map(({ p }) => p),
	);
	const order = Array.from({ length: Math.max(0, ...ranked.map((lane) => lane.length)) }, (_, i) =>
		ranked.flatMap((lane) => (lane[i] === undefined ? [] : [lane[i] as JevPacket])),
	).flat();
	const over = new Set(order.slice(max));
	return {
		asked: packets.filter((p) => !over.has(p)),
		overCap: packets.filter((p) => over.has(p)),
	};
}
