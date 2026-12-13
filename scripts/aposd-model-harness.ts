#!/usr/bin/env bun
/**
 * Model-stage harness for the two triaged APOSD kinds (research only; outside `trellis audit`).
 * Usage and the ship gate: docs/research/aposd-evaluation/model-harness.md.
 *   bun scripts/aposd-model-harness.ts --dry-run
 *   bun scripts/aposd-model-harness.ts --juror claude-cli --model haiku --record out.json
 *   bun scripts/aposd-model-harness.ts --replay out.json
 */
import { main } from "../src/research/harness-cli.ts";

try {
	await main(process.argv.slice(2));
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
