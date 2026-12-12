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

/**
 * Whether `findings` flag the injected unit in `path`: a finding of the injected kind that
 * starts at the injected line, or (repeated handlers) a member handler at or after it.
 */
export function flagsInjection(
	findings: readonly AposdFinding[],
	path: string,
	injection: Pick<Injection, "kind" | "line">,
): boolean {
	return findings.some((f) => {
		if (f.kind !== injection.kind || f.path !== path) return false;
		const members = f.facts?.members;
		if (injection.kind === "aposd.repeated-handler" && Array.isArray(members))
			return (members as Array<{ startLine: number }>).some((m) => m.startLine >= injection.line);
		return f.range.start.line === injection.line;
	});
}
