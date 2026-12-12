#!/usr/bin/env bun
/**
 * Merge a frozen expansion (labels + key) into the frozen gold set, giving one labels file and
 * one key file for the scorer. Research only.
 * usage: aposd-gold-merge.ts --labels a.json,b.json --keys a.json,b.json --out-labels <json> --out-key <json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { keyFileSchema, labelFileSchema } from "../src/research/gold-sampling.ts";

function list(args: string[], name: string): string[] {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) < 0 || value === undefined) throw new Error(`missing ${name}`);
	return value.split(",");
}

const args = process.argv.slice(2);
const labels = list(args, "--labels").map((f) =>
	labelFileSchema.parse(JSON.parse(readFileSync(f, "utf8"))),
);
const keys = list(args, "--keys").map((f) =>
	keyFileSchema.parse(JSON.parse(readFileSync(f, "utf8"))),
);
const first = labels[0];
const firstKey = keys[0];
if (first === undefined || firstKey === undefined) throw new Error("nothing to merge");
const items = labels.flatMap((l) => l.items);
if (new Set(items.map((i) => i.blindId)).size !== items.length)
	throw new Error("duplicate blindId");
writeFileSync(
	list(args, "--out-labels")[0] ?? "",
	`${JSON.stringify({ ...first, items }, null, "\t")}\n`,
);
writeFileSync(
	list(args, "--out-key")[0] ?? "",
	`${JSON.stringify({ ...firstKey, items: keys.flatMap((k) => k.items), shortfalls: [] }, null, "\t")}\n`,
);
