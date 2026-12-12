/**
 * Run the APOSD detectors over a directory and decide whether an injected unit was flagged
 * (research only; shared by the injector tests and the recall script).
 */
import { effectiveAposdConfig } from "../contract/index.ts";
import { discoverSourceInventory } from "../discovery/index.ts";
import { analyzeAposd } from "../metrics/aposd.ts";
import { buildSyntaxInventory } from "../syntax/index.ts";
import type { Injection } from "./violation-injectors.ts";

export type AposdFinding = ReturnType<typeof analyzeAposd>["findings"][number];

/** Every APOSD finding the real detectors report for the Python sources under `root`. */
export async function aposdFindingsIn(root: string): Promise<AposdFinding[]> {
	const inventory = await buildSyntaxInventory(await discoverSourceInventory(root));
	return analyzeAposd(inventory, effectiveAposdConfig({ enabled: true })).findings;
}

/** Identity of a finding independent of its line, for telling new findings from existing ones. */
export function findingKey(f: AposdFinding): string {
	return `${f.kind}\0${f.path}\0${String(f.facts?.ownerKey ?? "")}\0${f.summary}`;
}

/**
 * Whether `findings` flag the injected unit in `path`: a finding of the injected kind that
 * starts inside the injected lines [line, endLine] (repeated handlers: at least 3 member handlers
 * inside them). When `before` (findings of the unmodified tree) is given, a finding that already
 * existed there does not count: the match must be new.
 */
export function flagsInjection(
	findings: readonly AposdFinding[],
	path: string,
	injection: Pick<Injection, "kind" | "line" | "endLine">,
	before?: readonly AposdFinding[],
): boolean {
	const old = new Set((before ?? []).map(findingKey));
	const inside = (line: number) => line >= injection.line && line <= injection.endLine;
	return findings.some((f) => {
		if (f.kind !== injection.kind || f.path !== path || old.has(findingKey(f))) return false;
		const members = f.facts?.members;
		if (injection.kind === "aposd.repeated-handler" && Array.isArray(members))
			return (
				(members as Array<{ startLine: number }>).filter((m) => inside(m.startLine)).length >= 3
			);
		return inside(f.range.start.line);
	});
}
