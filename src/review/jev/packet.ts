/** Packet builder: one bounded source excerpt per `ask-jev` finding, hashed for caching. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { ReviewedFinding } from "../review.ts";
import { JEV_MODEL, JEV_RUBRIC_VERSION, jevQuestionsFor } from "./questions.ts";

export const PACKET_LIMITS = { excerptChars: 6000, contextLines: 15, maxFiles: 3 } as const;

export interface JevPacket {
	id: string;
	kind: string;
	path: string;
	line: number;
	summary: string;
	excerpts: { path: string; text: string; truncated: boolean }[];
}

function insideRoot(root: string, path: string): string | null {
	const full = resolve(root, path);
	const rel = relative(root, full);
	return isAbsolute(path) || rel.startsWith("..") || rel === "" ? null : full;
}

async function excerpt(
	root: string,
	path: string,
	from: number,
): Promise<{ path: string; text: string; truncated: boolean } | null> {
	const full = insideRoot(root, path);
	if (full === null) return null;
	let text: string;
	try {
		text = await readFile(full, "utf8");
	} catch {
		return null;
	}
	const lines = text.split("\n");
	const start = Math.max(0, from - 1 - PACKET_LIMITS.contextLines);
	const body = lines.slice(start, start + 2 * PACKET_LIMITS.contextLines + 40).join("\n");
	const truncated = body.length > PACKET_LIMITS.excerptChars;
	return { path, text: body.slice(0, PACKET_LIMITS.excerptChars), truncated };
}

/** Hash of everything a verdict depends on: model, rubric, kind and the excerpts. */
export function packetId(kind: string, summary: string, excerpts: JevPacket["excerpts"]): string {
	return createHash("sha256")
		.update(JSON.stringify([JEV_MODEL, JEV_RUBRIC_VERSION, kind, summary, excerpts]))
		.digest("hex")
		.slice(0, 24);
}

/** Packets for the findings the rule table sent to Jev; others, and unreadable files, are skipped. */
export async function buildPackets(
	root: string,
	findings: readonly ReviewedFinding[],
	filesOf: (finding: ReviewedFinding) => readonly string[],
): Promise<{ packets: JevPacket[]; skipped: string[] }> {
	const packets: JevPacket[] = [];
	const skipped: string[] = [];
	const seen = new Set<string>();
	for (const finding of findings) {
		if (finding.outcome !== "ask-jev" || jevQuestionsFor(finding.kind) === null) continue;
		const paths = [finding.path, ...filesOf(finding).filter((p) => p !== finding.path)].slice(
			0,
			PACKET_LIMITS.maxFiles,
		);
		const parts = await Promise.all(
			paths.map((path, index) => excerpt(root, path, index === 0 ? finding.line : 1)),
		);
		const excerpts = parts.filter((part) => part !== null);
		if (excerpts.length === 0) {
			skipped.push(`${finding.path}:${finding.line} (source not readable)`);
			continue;
		}
		const id = packetId(finding.kind, finding.summary, excerpts);
		if (seen.has(id)) continue;
		seen.add(id);
		packets.push({
			id,
			kind: finding.kind,
			path: finding.path,
			line: finding.line,
			summary: finding.summary,
			excerpts,
		});
	}
	return { packets, skipped };
}
