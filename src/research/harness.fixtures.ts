/** Hand-built items and packets for harness tests (research only; not part of any audit path). */
import type { JevPacket } from "../review/jev/packet.ts";
import type { Item } from "./model-harness.ts";

export function packet(id: string, truncated = false): JevPacket {
	return {
		id,
		kind: "aposd.shallow-module",
		path: "m.py",
		line: 1,
		truncated,
		record: { id, excerpts: [{ file: "file-1", text: "class A:\n    pass\n" }] },
		preamble: null,
		subject: null,
		partial: null,
		priority: 0,
	};
}

export function item(
	id: string,
	triage: Item["triage"],
	label: Item["label"],
	extra: Partial<Item> = {},
): Item {
	const p = packet(id);
	return {
		id,
		kind: "shallow-module",
		source: "devised",
		label,
		triage,
		band: triage === "needs-model" ? "M1" : triage,
		holdout: false,
		view: "whole",
		packets: { on: p, off: p },
		...extra,
	};
}
