/**
 * Extra example sources for the APOSD evaluation (research only; outside `trellis audit`). Every
 * item lives in its own pool, `source: "extra:<name>"`: never mixed into the 510 items or the
 * devised labels, never used for held-out claims, and labelled by a blind jury (model-labelled,
 * never gold). The four held-out repositories are excluded from any mining used for tuning.
 */
import { createHash } from "node:crypto";
import { GOLD_QUESTIONS } from "./gold-sampling.ts";
import type { BlindItem } from "./harness-routed.ts";
import type { HarnessKind } from "./model-harness.ts";

export const HELD_OUT_REPOSITORIES = ["jinja", "packaging", "pydantic", "sqlalchemy"] as const;

export type ExtraRole = "candidate-positive" | "paired-negative" | "fixture";

export interface ExtraItem {
	id: string;
	source: `extra:${string}`;
	kind: HarnessKind;
	role: ExtraRole;
	/** Shared by a candidate positive and its paired negative. */
	pairId: string | null;
	/** The code a juror reads. Never written next to the committed files. */
	text: string;
	/** What the source implies (rule id, comment class); a hint, never a label. */
	hint: string;
	meta: Record<string, string>;
}

export const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Stable, opaque id from the source name and the identifying parts. */
export const extraId = (name: string, ...parts: readonly string[]): string =>
	sha(`${name}\0${parts.join("\0")}`).slice(0, 16);

export function blindItems(items: readonly ExtraItem[]): BlindItem[] {
	return items
		.map((item) => ({
			id: item.id,
			kind: item.kind,
			question: GOLD_QUESTIONS[`aposd.${item.kind}`],
			excerpt: item.text,
		}))
		.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export interface ExtraKeyRow {
	id: string;
	source: string;
	kind: HarnessKind;
	role: ExtraRole;
	pairId: string | null;
	hint: string;
	meta: Record<string, string>;
}

export function keyRows(items: readonly ExtraItem[]): ExtraKeyRow[] {
	return items.map(({ text: _text, ...row }) => row).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** What the fetchers actually hit; never probed separately. */
export interface HostEntry {
	host: string;
	ok: boolean;
	detail: string;
}

export class HostLog {
	readonly entries: HostEntry[] = [];

	note(host: string, ok: boolean, detail: string): void {
		this.entries.push({ host, ok, detail });
	}
}
