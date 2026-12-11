#!/usr/bin/env bun
/**
 * Draw the APOSD gold-set label file from pinned python-calibration checkouts.
 *
 * Research only: reads checkouts, writes two JSON files, feeds nothing into scoring.
 * usage: aposd-gold-sample.ts --prepared-root <dir> --seed <text> --labels <out.json> --key <out.json> [--only id,id]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { effectiveAposdConfig } from "../src/contract/index.ts";
import { discoverSourceInventory } from "../src/discovery/index.ts";
import { analyzeAposd } from "../src/metrics/aposd.ts";
import { pythonAposdFacts } from "../src/python/aposd-facts.ts";
import {
	GOLD_KINDS,
	type GoldCandidate,
	type GoldKind,
	sampleGoldSet,
} from "../src/research/gold-sampling.ts";
import { buildSyntaxInventory } from "../src/syntax/index.ts";
import type { FileSyntax } from "../src/syntax/types.ts";

const MAX_EXCERPT_LINES = 60;
const CLASS_KINDS = [
	"aposd.pass-through-class",
	"aposd.trivial-accessors",
	"aposd.shallow-module",
] as const;
const TRY_KINDS = ["aposd.exception-density", "aposd.repeated-handler"] as const;

interface Span {
	start: number;
	end: number;
}

function argument(args: string[], name: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) < 0 || value === undefined) throw new Error(`missing ${name}`);
	return value;
}

function excerpt(text: string, span: Span): string {
	const lines = text.split(/\r?\n/).slice(span.start - 1, span.end);
	const kept = lines.slice(0, MAX_EXCERPT_LINES);
	const body = kept.map((line, i) => `${String(span.start + i).padStart(5)} | ${line}`);
	if (lines.length > kept.length) body.push(`      | … ${lines.length - kept.length} more lines`);
	return body.join("\n");
}

function candidate(
	repository: string,
	kind: GoldKind,
	path: string,
	span: Span,
	flagged: boolean,
	text: string,
): GoldCandidate {
	return {
		id: `${repository}:${path}:${span.start}:${kind}`,
		repository,
		kind,
		path,
		startLine: span.start,
		endLine: span.end,
		flagged,
		excerpt: excerpt(text, span),
	};
}

type GoldRange = { start: { line: number }; end: { line: number } };
type PythonFile = Extract<FileSyntax, { language: "python" }>;

function isPython(file: FileSyntax): file is PythonFile {
	return file.language === "python" && file.sourceSet === "production" && file.text !== undefined;
}

/** Unflagged units of one file: eligible callables, classes and try spans no finding covers. */
function unflaggedIn(
	repository: string,
	file: PythonFile,
	flaggedAt: ReadonlySet<string>,
): GoldCandidate[] {
	const text = file.text ?? "";
	const facts = pythonAposdFacts(file.parserTree, text, file.executableLineKinds);
	const out: GoldCandidate[] = [];
	const add = (kind: GoldKind, range: GoldRange) => {
		const span = { start: range.start.line, end: range.end.line };
		if (!flaggedAt.has(`${kind}\0${file.path}\0${span.start}`))
			out.push(candidate(repository, kind, file.path, span, false, text));
	};
	for (const fn of facts.callables.filter((c) => !c.stub && c.sloc >= 2)) {
		if (fn.classIndex !== null) add("aposd.pass-through-method", fn.range);
		if (fn.params.length >= 2) add("aposd.pass-through-variable", fn.range);
	}
	for (const cls of facts.classes) for (const kind of CLASS_KINDS) add(kind, cls.range);
	const first = facts.tries[0];
	const last = facts.tries.at(-1);
	if (first !== undefined && last !== undefined && facts.tries.length >= 2)
		for (const kind of TRY_KINDS) add(kind, { start: first.range.start, end: last.range.end });
	return out;
}

async function repositoryCandidates(repository: string, root: string): Promise<GoldCandidate[]> {
	const inventory = await buildSyntaxInventory(await discoverSourceInventory(root));
	const findings = analyzeAposd(inventory, effectiveAposdConfig({ enabled: true })).findings;
	const flaggedAt = new Set(findings.map((f) => `${f.kind}\0${f.path}\0${f.range.start.line}`));
	const files = inventory.files.filter(isPython);
	const textOf = new Map(files.map((f) => [f.path, f.text ?? ""]));
	const out: GoldCandidate[] = [];
	for (const f of findings) {
		const text = textOf.get(f.path);
		const kind = GOLD_KINDS.find((k) => k === f.kind);
		if (text === undefined || kind === undefined) continue;
		out.push(
			candidate(
				repository,
				kind,
				f.path,
				{ start: f.range.start.line, end: f.range.end.line },
				true,
				text,
			),
		);
	}
	for (const file of files) out.push(...unflaggedIn(repository, file, flaggedAt));
	return out;
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const prepared = resolve(argument(args, "--prepared-root"));
	const manifest = JSON.parse(
		readFileSync(resolve(import.meta.dir, "../corpus/python-calibration/manifest.json"), "utf8"),
	) as { repositories: Array<{ id: string; scopes: Array<{ path: string }> }> };
	const candidates: GoldCandidate[] = [];
	const only = args.includes("--only") ? argument(args, "--only").split(",") : null;
	for (const repo of manifest.repositories.filter((r) => only === null || only.includes(r.id))) {
		for (const scope of repo.scopes) {
			const root = resolve(prepared, repo.id, scope.path);
			const local = relative(resolve(prepared, repo.id), root);
			if (local.startsWith("..") || isAbsolute(local)) throw new Error(`${repo.id}: scope escapes`);
			candidates.push(...(await repositoryCandidates(repo.id, root)));
		}
	}
	const { labels, key } = sampleGoldSet(candidates, { seed: argument(args, "--seed") });
	writeFileSync(argument(args, "--labels"), `${JSON.stringify(labels, null, "\t")}\n`);
	writeFileSync(argument(args, "--key"), `${JSON.stringify(key, null, "\t")}\n`);
	console.error(`wrote ${labels.items.length} items; shortfalls: ${key.shortfalls.length}`);
	for (const s of key.shortfalls) console.error(`  ${s.kind} ${s.stratum}: ${s.got}/${s.wanted}`);
}

await main();
