#!/usr/bin/env bun
/**
 * One more juror for the APOSD gold set, run through the local Claude Code CLI (`claude -p`), so it
 * uses the Claude Code login instead of a paid API key. Same blind rules and output as
 * aposd-gold-openrouter-juror.ts: the juror sees only the blinded excerpts, through the shared isolated runner
 * (src/review/claude-cli.ts: no tools, no MCP, safe mode, nothing persisted, empty directory). Research only.
 * usage: aposd-gold-cli-juror.ts --labels <json> --out-dir <dir> --name <juror> [--model haiku]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { labelFileSchema } from "../src/research/gold-sampling.ts";
import { readOutcome, spawnClaude } from "../src/review/claude-cli.ts";

const CHUNK = 13;
const answerSchema = z.record(z.string(), z.enum(["yes", "no", "unsure"]));

const SYSTEM = [
	"You are one juror labelling code-design findings.",
	"For every item answer yes if the answer to its question is clearly yes for the code shown,",
	"no if clearly no, unsure if you cannot tell from the excerpt.",
	"Judge on the code only. Many items are fine code: do not say yes by default.",
	"Reply with only a JSON object mapping each blindId to yes, no or unsure.",
].join(" ");

function argument(args: string[], name: string, fallback?: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) >= 0 && value !== undefined) return value;
	if (fallback !== undefined) return fallback;
	throw new Error(`missing ${name}`);
}

/** Runs one call through the shared isolated runner (no tools, safe mode, nothing persisted). */
function runClaude(model: string, input: string): string {
	const outcome = readOutcome(spawnClaude({ model, system: SYSTEM, input }));
	if ("failure" in outcome) throw new Error(`claude failed (${outcome.failure.errorClass})`);
	return outcome.envelope.text;
}

/** Pulls the single JSON object out of the reply, tolerating a code fence around it. */
function parseAnswer(stdout: string): Record<string, string> | undefined {
	const start = stdout.indexOf("{");
	const end = stdout.lastIndexOf("}");
	if (start < 0 || end <= start) return undefined;
	try {
		const parsed = answerSchema.safeParse(JSON.parse(stdout.slice(start, end + 1)));
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

function main(): void {
	const args = process.argv.slice(2);
	const file = labelFileSchema.parse(
		JSON.parse(readFileSync(resolve(argument(args, "--labels")), "utf8")),
	);
	const outDir = resolve(argument(args, "--out-dir"));
	const name = argument(args, "--name");
	const model = argument(args, "--model", "haiku");
	const items = file.items.map((i) => ({
		blindId: i.blindId,
		kind: i.kind,
		question: i.question,
		focus: i.focus,
		repository: i.repository,
		path: i.path,
		excerpt: i.excerpt,
	}));
	for (let start = 0, n = 0; start < items.length; start += CHUNK, n++) {
		const chunk = items.slice(start, start + CHUNK);
		const input = JSON.stringify(chunk);
		const labels =
			parseAnswer(runClaude(model, input)) ?? parseAnswer(runClaude(model, input)) ?? {};
		const out = Object.fromEntries(chunk.map((i) => [i.blindId, labels[i.blindId] ?? "unsure"]));
		writeFileSync(join(outDir, `${name}-${n}.json`), JSON.stringify(out));
		console.error(`chunk ${n}: ${Object.keys(labels).length}/${chunk.length} answered`);
	}
	console.error(`done: ${items.length} items via Claude Code CLI (${model})`);
}

main();
