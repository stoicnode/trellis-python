#!/usr/bin/env bun
/**
 * One more juror for the APOSD gold set, run through the local Claude Code CLI (`claude -p`), so it
 * uses the Claude Code subscription instead of a paid API. Same blind rules and output as
 * aposd-gold-openrouter-juror.ts: the juror sees only the blinded excerpts, from an empty temp
 * directory with no tools, no MCP servers and no project settings. Research only.
 * usage: aposd-gold-cli-juror.ts --labels <json> --out-dir <dir> --name <juror> [--model haiku]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { labelFileSchema } from "../src/research/gold-sampling.ts";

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

/** Runs one `claude -p` call; strips API keys from the env so the subscription login is used. */
function runClaude(model: string, input: string, cwd: string): string {
	const env = { ...process.env };
	delete env.ANTHROPIC_API_KEY;
	delete env.ANTHROPIC_AUTH_TOKEN;
	const result = spawnSync(
		"claude",
		[
			"-p",
			"--model",
			model,
			"--tools",
			"",
			"--strict-mcp-config",
			"--disable-slash-commands",
			"--setting-sources",
			"",
			"--system-prompt",
			SYSTEM,
		],
		{ cwd, env, input, encoding: "utf8", timeout: 300_000, maxBuffer: 16 * 1024 * 1024 },
	);
	if (result.status !== 0) throw new Error(`claude exited ${result.status}: ${result.stderr}`);
	return result.stdout;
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
	const cwd = mkdtempSync(join(tmpdir(), "aposd-cli-juror-"));
	try {
		for (let start = 0, n = 0; start < items.length; start += CHUNK, n++) {
			const chunk = items.slice(start, start + CHUNK);
			const input = JSON.stringify(chunk);
			const labels =
				parseAnswer(runClaude(model, input, cwd)) ??
				parseAnswer(runClaude(model, input, cwd)) ??
				{};
			const out = Object.fromEntries(chunk.map((i) => [i.blindId, labels[i.blindId] ?? "unsure"]));
			writeFileSync(join(outDir, `${name}-${n}.json`), JSON.stringify(out));
			console.error(`chunk ${n}: ${Object.keys(labels).length}/${chunk.length} answered`);
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
	console.error(`done: ${items.length} items via Claude Code CLI (${model}), no API spend`);
}

main();
