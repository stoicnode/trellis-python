/**
 * Packet builder: one packet per `ask-jev` finding holding the code of the flagged
 * unit itself (the finding's own line span; each chain function for a pass-through
 * variable; each clone member at the clone's lines). Packets carry no detector text
 * and no real paths (files are named `file-1`, `file-2`), so a verdict reflects the
 * code alone. An excerpt that had to be cut marks the packet truncated, and the stage
 * answers `uncertain` for it without asking the model.
 */
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { ReviewedFinding } from "../review.ts";
import { JEV_MODEL, JEV_RUBRIC_VERSION, jevQuestionsFor } from "./questions.ts";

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
export function packetId(kind: string, excerpts: JevRecord["excerpts"]): string {
	return createHash("sha256")
		.update(JSON.stringify([JEV_MODEL, JEV_RUBRIC_VERSION, kind, excerpts]))
		.digest("hex")
		.slice(0, 24);
}

/** Packets for the findings the rule table sent to Jev; kinds without a question are listed as skipped. */
export async function buildPackets(
	root: string,
	findings: readonly ReviewedFinding[],
	spansOf: (finding: ReviewedFinding) => readonly Span[],
): Promise<{ packets: JevPacket[]; skipped: string[] }> {
	const packets: JevPacket[] = [];
	const skipped: string[] = [];
	const seen = new Set<string>();
	for (const finding of findings.filter((f) => f.outcome === "ask-jev")) {
		const where = `${finding.path}:${finding.line}`;
		if (jevQuestionsFor(finding.kind) === null) {
			skipped.push(`${where} (${finding.kind} has no Jev question)`);
			continue;
		}
		const spans = spansOf(finding);
		let truncated = spans.length > PACKET_LIMITS.maxSpans;
		const parts: { file: string; text: string }[] = [];
		for (const span of spans.slice(0, PACKET_LIMITS.maxSpans)) {
			const part = await excerpt(root, span);
			if (part === null) continue;
			truncated ||= part.truncated;
			parts.push({ file: `file-${parts.length + 1}`, text: part.text });
		}
		if (parts.length === 0) {
			skipped.push(`${where} (source not readable)`);
			continue;
		}
		const id = packetId(finding.kind, parts);
		if (seen.has(id)) continue;
		seen.add(id);
		packets.push({
			id,
			kind: finding.kind,
			path: finding.path,
			line: finding.line,
			truncated,
			record: { id, excerpts: parts },
		});
	}
	return { packets, skipped };
}
