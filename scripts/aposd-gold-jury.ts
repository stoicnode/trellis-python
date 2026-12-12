#!/usr/bin/env bun
/**
 * Merge model-juror label maps into the gold-set label file and report per-kind precision,
 * estimated recall, held-out gate and juror agreement. Output is "model-labelled", not human gold.
 * usage: aposd-gold-jury.ts --labels <json> --key <json> --jurors <dir of <name>-<n>.json> --out <report.json> --labelled-out <json>
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { heldOutGate, joinLabels, kindStats } from "../src/research/gold-metrics.ts";
import { GOLD_KINDS, keyFileSchema, labelFileSchema } from "../src/research/gold-sampling.ts";
import { applyJury, type JuryLabel } from "../src/research/model-jury.ts";

const mapSchema = z.record(z.string(), z.enum(["yes", "no", "unsure"]));

function argument(args: string[], name: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) < 0 || value === undefined) throw new Error(`missing ${name}`);
	return resolve(value);
}

function readJurors(dir: string): Record<string, Record<string, JuryLabel>> {
	const jurors: Record<string, Record<string, JuryLabel>> = {};
	for (const file of readdirSync(dir)
		.filter((f) => f.endsWith(".json"))
		.sort()) {
		const name = file.replace(/-\d+\.json$/, "");
		const parsed = mapSchema.parse(JSON.parse(readFileSync(join(dir, file), "utf8")));
		jurors[name] = { ...(jurors[name] ?? {}), ...parsed };
	}
	return jurors;
}

const args = process.argv.slice(2);
const labels = labelFileSchema.parse(JSON.parse(readFileSync(argument(args, "--labels"), "utf8")));
const key = keyFileSchema.parse(JSON.parse(readFileSync(argument(args, "--key"), "utf8")));
const jury = applyJury(labels, readJurors(argument(args, "--jurors")));
const items = joinLabels(jury.labels, key);
const pool = (kind: string, stratum: "flagged" | "unflagged") =>
	key.pools.find((p) => p.kind === kind && p.stratum === stratum)?.size ?? 0;
const kinds = GOLD_KINDS.filter((kind) => items.some((i) => i.kind === kind)).map((kind) => ({
	...kindStats(items, kind, { flagged: pool(kind, "flagged"), unflagged: pool(kind, "unflagged") }),
	heldOutGate: heldOutGate(items, kind),
}));
writeFileSync(
	argument(args, "--out"),
	`${JSON.stringify({ provenance: "model-labelled, not human gold", unanimous: jury.unanimous, items: items.length, fleissKappa: jury.kappa, pairwiseCohenKappa: jury.pairwise, kinds }, null, "\t")}\n`,
);
writeFileSync(argument(args, "--labelled-out"), `${JSON.stringify(jury.labels, null, "\t")}\n`);
