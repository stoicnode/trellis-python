/**
 * Triage records for research scripts: every eligible class and every module with the band triage
 * gave it, including exempt units that emit no finding (research only; outside `trellis audit`).
 */

import type { SourceConfig } from "../contract/index.ts";
import { discoverSourceInventory } from "../discovery/index.ts";
import { fileFacts } from "../metrics/aposd.ts";
import { ClassIndex } from "../metrics/aposd-bases.ts";
import { exceptionalNames } from "../metrics/aposd-exceptions.ts";
import { type DensityRecord, densityRecord } from "../metrics/aposd-handlers.ts";
import { type ShallowRecord, shallowRecords } from "../metrics/aposd-shallow.ts";
import { buildSyntaxInventory } from "../syntax/index.ts";

export interface TriageScan {
	shallow: ShallowRecord[];
	density: DensityRecord[];
}

/** Triage every Python file under `root`; `source` carries the audit's source-set overrides. */
export async function triageRecordsIn(root: string, source?: SourceConfig): Promise<TriageScan> {
	const inventory = await buildSyntaxInventory(
		await discoverSourceInventory(root, source === undefined ? {} : { source }),
	);
	const files = fileFacts(inventory);
	const production = files.filter((entry) => entry.sourceSet === "production");
	const exceptions = exceptionalNames(production);
	return {
		shallow: shallowRecords(production, new ClassIndex(files), exceptions),
		density: production.flatMap((entry) => densityRecord(entry, exceptions) ?? []),
	};
}
