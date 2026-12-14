/**
 * Per-side APOSD facts of one commit (research only; no model, no scoring input): the touched
 * Python files of one version are written to a private temp directory, parsed once, and read for
 * the triage records (shallow classes, exception density) and the findings of the four
 * finding-only kinds. The facts see only the touched files, so a cross-file effect on an untouched
 * file is invisible (a documented limit).
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { effectiveAposdConfig } from "../contract/index.ts";
import { discoverSourceInventory } from "../discovery/index.ts";
import { analyzeAposd, fileFacts } from "../metrics/aposd.ts";
import { ClassIndex } from "../metrics/aposd-bases.ts";
import { exceptionalNames } from "../metrics/aposd-exceptions.ts";
import { densityRecord } from "../metrics/aposd-handlers.ts";
import { shallowRecords } from "../metrics/aposd-shallow.ts";
import { buildSyntaxInventory } from "../syntax/index.ts";
import type { TriageScan } from "./aposd-triage.ts";
import { enclosingDef, scanText } from "./commit-fix-defs.ts";
import type { Tree } from "./survival-text.ts";

/** The finding-only kinds (the two triaged kinds are read from the triage records). */
export const FINDING_KINDS = [
	"pass-through-method",
	"pass-through-class",
	"pass-through-variable",
	"repeated-handler",
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export interface KindFinding {
	kind: FindingKind;
	path: string;
	/** The analyzer's own unit identity (`class:Wrap/function:a`, `handler:<digest>`). */
	owner: string;
	line: number;
	endLine: number;
	/** A magnitude of the finding when it has one (forwarders, functions, intermediates). */
	size: number | null;
	/** Enclosing class name for member findings, else null. */
	className: string | null;
	/** The defs the finding is about (forwarders, chain functions, functions sharing a handler). */
	defs: string[];
	/**
	 * What the finding forwards, with every callee name left out (forwarded parameters, arity, size
	 * of the forwarder), so the same finding under renamed callees compares equal; null when the
	 * kind has no such structure.
	 */
	shape: string | null;
}

export interface SideFacts {
	tree: Tree;
	scan: TriageScan;
	findings: KindFinding[];
}

const PREFIX = "aposd.";

function sizeOf(kind: FindingKind, facts: Record<string, unknown>): number | null {
	if (kind === "pass-through-class" && Array.isArray(facts.forwarders))
		return facts.forwarders.length;
	if (kind === "repeated-handler" && typeof facts.functions === "number") return facts.functions;
	if (kind === "pass-through-variable" && typeof facts.intermediates === "number")
		return facts.intermediates;
	return null;
}

const strings = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** Names of the defs a finding concerns, read from its facts (handlers: from the member lines). */
function defsOf(kind: FindingKind, facts: Record<string, unknown>, text: string): string[] {
	if (kind === "pass-through-method") return typeof facts.name === "string" ? [facts.name] : [];
	if (kind === "pass-through-class") return strings(facts.forwarders);
	if (kind === "pass-through-variable")
		return strings(
			(Array.isArray(facts.chain) ? facts.chain : []).map(
				(hop: { function?: unknown }) => hop.function,
			),
		);
	const members = Array.isArray(facts.members) ? facts.members : [];
	return [
		...new Set(
			members.flatMap((m: { startLine?: unknown }) => {
				const name = typeof m.startLine === "number" ? enclosingDef(text, m.startLine) : null;
				return name === null ? [] : [name];
			}),
		),
	];
}

/** The object a forwarder calls through: `self.x` in `return self.x.m(v)`, `super()` for super calls. */
const RECEIVER = /\b(self(?:\.\w+)*|super\(\))\.\w+\(/;

/**
 * Parameters, body size and receiver path of each def a finding is about, plus the enclosing
 * class and the threaded parameter: two forwarders share a shape only when they are the same
 * kind of forwarder of the same class through the same receiver.
 */
function shapeOf(
	kind: FindingKind,
	facts: Record<string, unknown>,
	defs: string[],
	text: string,
	owner: string,
) {
	if (kind !== "pass-through-method" && kind !== "pass-through-variable") return null;
	const spans = scanText(text).defs;
	const cls = classOf(owner);
	const parts = defs.map((name) => {
		const d = spans.find((s) => s.name === name && (cls === null || s.cls === cls));
		if (d === undefined) return name;
		const receiver = d.body.join(" ").match(RECEIVER)?.[1] ?? "";
		return `(${d.params.join(",")}):${d.body.length}:${receiver}`;
	});
	const hops = Array.isArray(facts.chain)
		? facts.chain.map((h: { parameter?: unknown }) => String(h.parameter))
		: [];
	return `${kind}|${cls ?? ""}|${String(facts.parameter ?? "")}|${hops.join(">")}|${parts.join(";")}`;
}

const classOf = (owner: string): string | null => owner.match(/^class:([^/]+)/)?.[1] ?? null;

/** Write `tree` under a fresh temp directory (the caller removes it). */
function materialise(tree: Tree): string {
	const root = mkdtempSync(join(tmpdir(), "commit-fix-"));
	for (const [path, text] of tree) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

/** Facts of one version of the touched files. */
export async function scanSide(tree: Tree): Promise<SideFacts> {
	if (tree.size === 0) return { tree, scan: { shallow: [], density: [] }, findings: [] };
	const root = materialise(tree);
	try {
		const inventory = await buildSyntaxInventory(await discoverSourceInventory(root, {}));
		const files = fileFacts(inventory);
		const production = files.filter((entry) => entry.sourceSet === "production");
		const exceptions = exceptionalNames(production);
		const scan: TriageScan = {
			shallow: shallowRecords(production, new ClassIndex(files), exceptions),
			density: production.flatMap((entry) => densityRecord(entry, exceptions) ?? []),
		};
		const found = analyzeAposd(inventory, effectiveAposdConfig({ enabled: true })).findings;
		const findings = found.flatMap((f): KindFinding[] => {
			const kind = FINDING_KINDS.find((k) => `${PREFIX}${k}` === f.kind);
			const facts = f.facts ?? {};
			if (kind === undefined || facts.sourceSet !== "production") return [];
			const owner = typeof facts.ownerKey === "string" ? facts.ownerKey : "";
			const text = tree.get(f.path) ?? "";
			const defs = defsOf(kind, facts, text);
			return [
				{
					kind,
					path: f.path,
					owner,
					line: f.range.start.line,
					endLine: f.range.end.line,
					size: sizeOf(kind, facts),
					className: classOf(owner),
					defs,
					shape: shapeOf(kind, facts, defs, text, owner),
				},
			];
		});
		return { tree, scan, findings };
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
