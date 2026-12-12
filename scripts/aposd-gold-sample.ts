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
const INTERFACE_BASE = /\b(Protocol|ABC|Enum|IntEnum|StrEnum|Flag|TypedDict|NamedTuple)\b/;
const DUNDER = /^__.*__$/;

interface Span {
	start: number;
	end: number;
}

type PythonFile = Extract<FileSyntax, { language: "python" }>;

function isPython(file: FileSyntax): file is PythonFile {
	return file.language === "python" && file.sourceSet === "production" && file.text !== undefined;
}

/** Pull the start of a span up over directly attached decorators, including multi-line ones. */
function withDecorators(lines: readonly string[], span: Span): Span {
	let start = span.start;
	for (let moved = true; moved && start > 1; ) {
		moved = false;
		for (let k = start - 1; k >= Math.max(1, start - 12); k--) {
			if (!(lines[k - 1] ?? "").trim().startsWith("@")) continue;
			const block = lines.slice(k - 1, start - 1).join("\n");
			const balance = (block.match(/[([{]/g)?.length ?? 0) - (block.match(/[)\]}]/g)?.length ?? 0);
			if (balance === 0) {
				start = k;
				moved = true;
			}
			break;
		}
	}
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
	/** Path as the labeller sees it: scope-relative path prefixed with the scope directory. */
	shownPath: string;
	/** Hop spans of a flagged pass-through-variable chain, keyed by root line and parameter. */
	chains: ReadonlyMap<string, readonly Span[]>;
	/** Every (function line, parameter) that is a hop of some flagged chain. */
	chainHops: ReadonlySet<string>;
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
	wholeUnit?: Span,
): GoldCandidate | null {
	const first = spans[0];
	const last = spans.at(-1);
	if (first === undefined || last === undefined) return null;
	return {
		id: `${ctx.repository}:${ctx.shownPath}:${first.start}:${kind}:${focus}`,
		repository: ctx.repository,
		kind,
		path: ctx.shownPath,
		startLine: wholeUnit?.start ?? first.start,
		endLine: wholeUnit?.end ?? Math.max(...spans.map((s) => s.end)),
		flagged,
		focus,
		excerpt: render(ctx.text, spans),
	};
}

/** Where a parameter goes next: the same-file callables its pass-on call sites name. */
function calleeSpans(ctx: FileContext, fn: CallableFact, param: string): Span[] {
	const use = fn.paramUses.find((u) => u.param === param);
	const names = new Set(
		(use?.passes ?? []).flatMap((p) => (p.callee.kind === "other" ? [] : [p.callee.name])),
	);
	return ctx.facts.callables
		.filter((c) => names.has(c.name) && c.index !== fn.index)
		.slice(0, 2)
		.map((c) => spanOf(c.range));
}

function variableCandidates(ctx: FileContext, fn: CallableFact): Array<GoldCandidate | null> {
	const span = spanOf(fn.range);
	const skip = fn.classIndex !== null && !fn.decorators.includes("staticmethod") ? 1 : 0;
	return fn.paramUses.flatMap((use) => {
		if (fn.params.findIndex((p) => p.name === use.param) < skip) return [];
		const key = `${ctx.path}\0${span.start}\0${use.param}`;
		const isFlagged = ctx.flagged("aposd.pass-through-variable", span.start, use.param);
		if (isFlagged) {
			const chain = ctx.chains.get(key) ?? [span];
			return [make(ctx, "aposd.pass-through-variable", chain, true, use.param)];
		}
		const nearMiss = use.passes.length > 0 && use.otherUses === 0 && !ctx.chainHops.has(key);
		return nearMiss
			? [
					make(
						ctx,
						"aposd.pass-through-variable",
						[span, ...calleeSpans(ctx, fn, use.param)],
						false,
						use.param,
					),
				]
			: [];
	});
}

function callableCandidates(ctx: FileContext): Array<GoldCandidate | null> {
	const out: Array<GoldCandidate | null> = [];
	for (const fn of ctx.facts.callables) {
		const span = spanOf(fn.range);
		const flaggedMethod = ctx.flagged("aposd.pass-through-method", span.start);
		const nearMiss = !fn.stub && fn.sloc <= 10 && fn.params.length >= 1 && !DUNDER.test(fn.name);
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
			...methods.map((m) => ({
				start: m.range.start.line,
				end: Math.min(m.range.end.line, m.range.start.line + 2),
			})),
		];
		const whole = spanOf(cls.range);
		const topLevelPublic =
			cls.isPublic && cls.parentCallable === null && !INTERFACE_BASE.test(cls.bases.join(" "));
		const publicCount = methods.filter(
			(m) => m.isPublic && !DUNDER.test(m.name) && m.parentCallable === null,
		).length;
		const eligible: Record<(typeof CLASS_KINDS)[number], boolean> = {
			"aposd.pass-through-class": topLevelPublic && publicCount >= 3,
			"aposd.shallow-module": topLevelPublic && publicCount >= 3,
			"aposd.trivial-accessors": methods.some((m) => m.accessor !== null),
		};
		for (const kind of CLASS_KINDS) {
			const isFlagged = ctx.flagged(kind, cls.range.start.line);
			if (isFlagged || eligible[kind]) out.push(make(ctx, kind, spans, isFlagged, "", whole));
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

async function repositoryCandidates(
	repository: string,
	root: string,
	scopePath: string,
): Promise<GoldCandidate[]> {
	const inventory = await buildSyntaxInventory(await discoverSourceInventory(root));
	const findings = analyzeAposd(inventory, effectiveAposdConfig({ enabled: true })).findings;
	const flaggedAt = new Set(
		findings.flatMap((f) => {
			const focus = typeof f.facts?.parameter === "string" ? f.facts.parameter : "";
			const classOnly = f.kind === "aposd.shallow-module" && f.facts?.unitKind !== "class";
			return classOnly ? [] : [`${f.kind}\0${f.path}\0${f.range.start.line}\0${focus}`];
		}),
	);
	const chains = new Map<string, Span[]>();
	const chainHops = new Set<string>();
	for (const f of findings) {
		const hops = f.facts?.chain;
		if (f.kind !== "aposd.pass-through-variable" || !Array.isArray(hops)) continue;
		const spans: Span[] = [];
		for (const hop of hops as Array<{ line: number; endLine: number; parameter: string }>) {
			spans.push({ start: hop.line, end: hop.endLine });
			chainHops.add(`${f.path}\0${hop.line}\0${hop.parameter}`);
		}
		chains.set(`${f.path}\0${f.range.start.line}\0${String(f.facts?.parameter)}`, spans);
	}
	const out: GoldCandidate[] = [];
	for (const file of inventory.files.filter(isPython)) {
		const text = file.text ?? "";
		const ctx: FileContext = {
			repository,
			path: file.path,
			shownPath: `${scopePath}/${file.path}`,
			chains,
			chainHops,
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
			candidates.push(...(await repositoryCandidates(repo.id, root, scope.path)));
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
