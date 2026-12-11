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
import { APOSD_THRESHOLDS, analyzeAposd } from "../src/metrics/aposd.ts";
import { type CallableFact, pythonAposdFacts } from "../src/python/aposd-facts.ts";
import { type GoldCandidate, type GoldKind, sampleGoldSet } from "../src/research/gold-sampling.ts";
import { buildSyntaxInventory } from "../src/syntax/index.ts";
import type { FileSyntax } from "../src/syntax/types.ts";

const CLASS_KINDS = [
	"aposd.pass-through-class",
	"aposd.trivial-accessors",
	"aposd.shallow-module",
] as const;
function argument(args: string[], name: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) < 0 || value === undefined) throw new Error(`missing ${name}`);
	return value;
}

const PER_SPAN_LINES = 14;
const TOTAL_LINES = 70;
const DUNDER = /^__.*__$/;

interface Span {
	start: number;
	end: number;
}

type PythonFile = Extract<FileSyntax, { language: "python" }>;

function isPython(file: FileSyntax): file is PythonFile {
	return file.language === "python" && file.sourceSet === "production" && file.text !== undefined;
}

/** Pull the start of a span up over directly attached decorator lines. */
function withDecorators(lines: readonly string[], span: Span): Span {
	let start = span.start;
	while (start > 1 && (lines[start - 2] ?? "").trim().startsWith("@")) start -= 1;
	return { start, end: span.end };
}

/** Numbered lines for each span, truncated per span and in total, with elision markers. */
function render(text: string, spans: readonly Span[]): string {
	const lines = text.split(/\r?\n/);
	const out: string[] = [];
	for (const raw of spans) {
		if (out.length >= TOTAL_LINES) {
			out.push("      | … further parts not shown");
			break;
		}
		const span = withDecorators(lines, raw);
		const shown = Math.min(span.end - span.start + 1, PER_SPAN_LINES);
		if (out.length > 0) out.push("      | ⋮");
		for (let n = span.start; n < span.start + shown; n++)
			out.push(`${String(n).padStart(5)} | ${lines[n - 1] ?? ""}`);
		if (span.end - span.start + 1 > shown)
			out.push(`      | … ${span.end - span.start + 1 - shown} more lines`);
	}
	return out.join("\n");
}

const spanOf = (range: GoldRange): Span => ({ start: range.start.line, end: range.end.line });

type GoldRange = { start: { line: number }; end: { line: number } };

/** Per-file context shared by the candidate builders. */
interface FileContext {
	repository: string;
	path: string;
	text: string;
	facts: ReturnType<typeof pythonAposdFacts>;
	flagged: (kind: GoldKind, line: number, focus?: string) => boolean;
}

function make(
	ctx: FileContext,
	kind: GoldKind,
	spans: readonly Span[],
	flagged: boolean,
	focus = "",
): GoldCandidate | null {
	const first = spans[0];
	const last = spans.at(-1);
	if (first === undefined || last === undefined) return null;
	return {
		id: `${ctx.repository}:${ctx.path}:${first.start}:${kind}:${focus}`,
		repository: ctx.repository,
		kind,
		path: ctx.path,
		startLine: first.start,
		endLine: Math.max(...spans.map((s) => s.end)),
		flagged,
		focus,
		excerpt: render(ctx.text, spans),
	};
}

function variableCandidates(ctx: FileContext, fn: CallableFact): Array<GoldCandidate | null> {
	const span = spanOf(fn.range);
	const skip = fn.classIndex === null ? 0 : 1;
	return fn.paramUses.flatMap((use) => {
		if (fn.params.findIndex((p) => p.name === use.param) < skip) return [];
		const isFlagged = ctx.flagged("aposd.pass-through-variable", span.start, use.param);
		const nearMiss = use.passes.length > 0 && use.otherUses === 0;
		return isFlagged || nearMiss
			? [make(ctx, "aposd.pass-through-variable", [span], isFlagged, use.param)]
			: [];
	});
}

function callableCandidates(ctx: FileContext): Array<GoldCandidate | null> {
	const out: Array<GoldCandidate | null> = [];
	for (const fn of ctx.facts.callables) {
		const span = spanOf(fn.range);
		const flaggedMethod = ctx.flagged("aposd.pass-through-method", span.start);
		const nearMiss = !fn.stub && fn.sloc <= 4 && fn.params.length >= 1 && !DUNDER.test(fn.name);
		if (flaggedMethod || nearMiss)
			out.push(make(ctx, "aposd.pass-through-method", [span], flaggedMethod));
		out.push(...variableCandidates(ctx, fn));
	}
	return out;
}

function classCandidates(ctx: FileContext): Array<GoldCandidate | null> {
	const out: Array<GoldCandidate | null> = [];
	for (const cls of ctx.facts.classes) {
		const methods = ctx.facts.callables.filter((c) => c.classIndex === cls.index);
		// A skeleton (class line, then each method's decorators and head) keeps size from giving status away.
		const spans = [
			{ start: cls.range.start.line, end: cls.range.start.line },
			...methods.map((m) => ({ start: m.range.start.line, end: m.range.start.line + 2 })),
		];
		const publicCount = methods.filter((m) => m.isPublic).length;
		const eligible: Record<(typeof CLASS_KINDS)[number], boolean> = {
			"aposd.pass-through-class": publicCount >= 3,
			"aposd.shallow-module": publicCount >= 3,
			"aposd.trivial-accessors": methods.some((m) => m.accessor !== null),
		};
		for (const kind of CLASS_KINDS) {
			const isFlagged = ctx.flagged(kind, cls.range.start.line);
			if (isFlagged || eligible[kind]) out.push(make(ctx, kind, spans, isFlagged));
		}
	}
	return out;
}

function tryCandidates(ctx: FileContext): Array<GoldCandidate | null> {
	const out: Array<GoldCandidate | null> = [];
	const tries = ctx.facts.tries;
	const first = tries[0];
	if (first !== undefined && tries.length >= 2)
		out.push(
			make(
				ctx,
				"aposd.exception-density",
				tries.map((t) => spanOf(t.range)),
				ctx.flagged("aposd.exception-density", first.range.start.line),
			),
		);
	const groups = new Map<string, Array<{ span: Span; callable: number }>>();
	for (const attempt of tries)
		for (const h of attempt.handlers) {
			if (h.callable === null || (h.calls === 0 && h.statements < 2)) continue;
			groups.set(h.bodyKey, [
				...(groups.get(h.bodyKey) ?? []),
				{ span: spanOf(h.range), callable: h.callable },
			]);
		}
	for (const members of groups.values()) {
		const functions = new Set(members.map((m) => m.callable)).size;
		const head = members[0];
		if (head === undefined || functions < 2) continue;
		const isFlagged = functions >= APOSD_THRESHOLDS.repeatedHandlerFunctions;
		out.push(
			make(
				ctx,
				"aposd.repeated-handler",
				members.map((m) => m.span),
				isFlagged,
			),
		);
	}
	return out;
}

async function repositoryCandidates(repository: string, root: string): Promise<GoldCandidate[]> {
	const inventory = await buildSyntaxInventory(await discoverSourceInventory(root));
	const findings = analyzeAposd(inventory, effectiveAposdConfig({ enabled: true })).findings;
	const flaggedAt = new Set(
		findings.flatMap((f) => {
			const focus = typeof f.facts?.parameter === "string" ? f.facts.parameter : "";
			const classOnly = f.kind === "aposd.shallow-module" && f.facts?.unitKind !== "class";
			return classOnly ? [] : [`${f.kind}\0${f.path}\0${f.range.start.line}\0${focus}`];
		}),
	);
	const out: GoldCandidate[] = [];
	for (const file of inventory.files.filter(isPython)) {
		const text = file.text ?? "";
		const ctx: FileContext = {
			repository,
			path: file.path,
			text,
			facts: pythonAposdFacts(file.parserTree, text, file.executableLineKinds),
			flagged: (kind, line, focus = "") =>
				flaggedAt.has(`${kind}\0${file.path}\0${line}\0${focus}`),
		};
		for (const c of [...callableCandidates(ctx), ...classCandidates(ctx), ...tryCandidates(ctx)])
			if (c !== null) out.push(c);
	}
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
	const { labels, key } = sampleGoldSet(candidates, {
		seed: argument(args, "--seed"),
		repositories: manifest.repositories.map((r) => r.id),
	});
	writeFileSync(argument(args, "--labels"), `${JSON.stringify(labels, null, "\t")}\n`);
	writeFileSync(argument(args, "--key"), `${JSON.stringify(key, null, "\t")}\n`);
	console.error(`wrote ${labels.items.length} items; shortfalls: ${key.shortfalls.length}`);
	for (const s of key.shortfalls) console.error(`  ${s.kind} ${s.stratum}: ${s.got}/${s.wanted}`);
}

await main();
