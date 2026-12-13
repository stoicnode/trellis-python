/**
 * Positive-example mining for the shallow-module and exception-density detectors (research only).
 *
 * Draws a blinded label file from a "suspect" stratum (worst by ratio / broadness) and an "other"
 * stratum, with a per-repository cap. Nothing here feeds `trellis audit` or scoring.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { discoverSourceInventory } from "../discovery/index.ts";
import { depthUnits } from "../metrics/aposd-depth.ts";
import { APOSD_THRESHOLDS, type AposdFile } from "../metrics/aposd-types.ts";
import type { HandlerFact } from "../python/aposd-fact-types.ts";
import { pythonAposdFacts } from "../python/aposd-facts.ts";
import { buildSyntaxInventory } from "../syntax/index.ts";
import type { FileSyntax } from "../syntax/types.ts";
import { keyFileSchema, type LabelFile, labelFileSchema } from "./gold-sampling.ts";

export const MINE_KINDS = ["aposd.shallow-module", "aposd.exception-density"] as const;
export type MineKind = (typeof MINE_KINDS)[number];
export const MINE_STRATA = ["suspect", "other"] as const;
export type MineStratum = (typeof MINE_STRATA)[number];

export const MINE_QUESTIONS: Record<MineKind, string> = {
	"aposd.shallow-module":
		"Is this class shallow: does its interface (public methods, parameters, attributes callers must know) cost nearly as much to learn as the functionality it provides, so that callers gain little from the abstraction?",
	"aposd.exception-density":
		"Does this module handle exceptions case by case in ways that make it more complex than needed, where simpler semantics (define the error out of existence, ignore a missing file, normalise input, one handler at a higher level) would remove most of these handlers?",
};

export interface MineCandidate {
	/** repository:path:startLine:kind, stable across runs. */
	id: string;
	repository: string;
	kind: MineKind;
	path: string;
	startLine: number;
	endLine: number;
	stratum: MineStratum;
	excerpt: string;
}

export const MINE_CAP_PER_STRATUM = 6;
export const MINE_SUSPECT_WANTED = 40;
export const MINE_OTHER_WANTED = 20;
const SHALLOW_LINES = 90;
const TRY_LINES = 16;
const TRY_TOTAL_LINES = 70;
const LOWEST_SHARE = 0.2;
const TOP_SHARE = 0.25;

export const mineKeyFileSchema = z.strictObject({
	...keyFileSchema.shape,
	items: z.array(
		z.strictObject({
			...keyFileSchema.shape.items.element.shape,
			stratum: z.enum(MINE_STRATA),
		}),
	),
});
export type MineKeyFile = z.infer<typeof mineKeyFileSchema>;

export interface MineOptions {
	seed: string;
	/** Repositories held out (read from key-v2.json `holdoutRepositories` only). */
	holdout: readonly string[];
	suspectWanted?: number;
	otherWanted?: number;
	capPerStratum?: number;
}

const INSTRUCTIONS =
	"For each item, answer the question with yes, no or unsure in `label` (optional `note`). " +
	"Judge the code shown, not who wrote it. Do not look at Trellis output while labelling.";

function digest(seed: string, domain: string, value: string): string {
	return createHash("sha256").update(`${seed}\0${domain}\0${value}`).digest("hex");
}

function shuffled<T>(items: readonly T[], seed: string, domain: string, id: (t: T) => string): T[] {
	return [...items].sort(
		(a, b) =>
			digest(seed, domain, id(a)).localeCompare(digest(seed, domain, id(b))) ||
			id(a).localeCompare(id(b)),
	);
}

/** Round-robin over shuffled repositories, at most `cap` per repository, until `wanted` or exhausted. */
export function drawCapped(
	pool: readonly MineCandidate[],
	wanted: number,
	cap: number,
	seed: string,
	domain: string,
): MineCandidate[] {
	const byRepo = new Map<string, MineCandidate[]>();
	for (const c of pool) byRepo.set(c.repository, [...(byRepo.get(c.repository) ?? []), c]);
	const queues = shuffled([...byRepo.keys()], seed, `${domain}-repos`, (r) => r).map((repo) =>
		shuffled(byRepo.get(repo) ?? [], seed, `${domain}-${repo}`, (c) => c.id).slice(0, cap),
	);
	const out: MineCandidate[] = [];
	for (let round = 0; round < cap && out.length < wanted; round++)
		for (const queue of queues) {
			const item = queue[round];
			if (item !== undefined && out.length < wanted) out.push(item);
		}
	return out;
}

/** Draw both strata for every kind, then blind and shuffle. */
export function sampleMined(
	candidates: readonly MineCandidate[],
	options: MineOptions,
): { labels: LabelFile; key: MineKeyFile } {
	const {
		seed,
		suspectWanted = MINE_SUSPECT_WANTED,
		otherWanted = MINE_OTHER_WANTED,
		capPerStratum = MINE_CAP_PER_STRATUM,
	} = options;
	const ids = new Set<string>();
	for (const c of candidates) {
		if (ids.has(c.id)) throw new Error(`duplicate candidate id: ${c.id}`);
		ids.add(c.id);
	}
	const holdout = new Set(options.holdout);
	const chosen: MineCandidate[] = [];
	const pools: MineKeyFile["pools"] = [];
	const shortfalls: MineKeyFile["shortfalls"] = [];
	for (const kind of MINE_KINDS)
		for (const stratum of MINE_STRATA) {
			const pool = candidates.filter((c) => c.kind === kind && c.stratum === stratum);
			const wanted = stratum === "suspect" ? suspectWanted : otherWanted;
			const drawn = drawCapped(pool, wanted, capPerStratum, seed, `${kind}-${stratum}`);
			const flaggedName = stratum === "suspect" ? ("flagged" as const) : ("unflagged" as const);
			pools.push({ kind, stratum: flaggedName, size: pool.length });
			if (drawn.length < wanted)
				shortfalls.push({
					kind,
					stratum: flaggedName,
					note: `pool ${pool.length}, ${new Set(pool.map((c) => c.repository)).size} repositories, cap ${capPerStratum}`,
					wanted,
					got: drawn.length,
				});
			chosen.push(...drawn);
		}
	const blinded = shuffled(
		chosen.map((c) => ({ c, blindId: digest(seed, "blind", c.id).slice(0, 16) })),
		seed,
		"order",
		(e) => e.blindId,
	);
	const labels = labelFileSchema.parse({
		version: 1,
		instructions: INSTRUCTIONS,
		items: blinded.map(({ c, blindId }) => ({
			blindId,
			kind: c.kind,
			question: MINE_QUESTIONS[c.kind],
			focus: "",
			repository: c.repository,
			path: c.path,
			startLine: c.startLine,
			endLine: c.endLine,
			excerpt: c.excerpt,
			label: null,
			note: "",
		})),
	});
	const key = mineKeyFileSchema.parse({
		version: 1,
		seed,
		holdoutRepositories: [...holdout].sort(),
		items: blinded.map(({ c, blindId }) => ({
			blindId,
			candidateId: c.id,
			kind: c.kind,
			flagged: c.stratum === "suspect",
			holdout: holdout.has(c.repository),
			stratum: c.stratum,
		})),
		pools,
		shortfalls,
	});
	return { labels, key };
}

// ---- candidate building ----------------------------------------------------------------------

type PythonFile = Extract<FileSyntax, { language: "python" }>;

function isProductionPython(file: FileSyntax): file is PythonFile {
	return file.language === "python" && file.sourceSet === "production" && file.text !== undefined;
}

const numbered = (lines: readonly string[], from: number, to: number): string[] => {
	const out: string[] = [];
	for (let n = from; n <= to; n++) out.push(`${String(n).padStart(5)} | ${lines[n - 1] ?? ""}`);
	return out;
};

function candidateId(repository: string, path: string, line: number, kind: MineKind): string {
	return `${repository}:${path}:${line}:${kind}`;
}

/** Ids of the lowest `share` of `items` by `score`, at least one when non-empty. */
function lowestShare<T>(items: readonly T[], share: number, score: (t: T) => number): Set<T> {
	const ranked = [...items].sort((a, b) => score(a) - score(b));
	return new Set(ranked.slice(0, Math.max(1, Math.ceil(ranked.length * share))));
}

function shallowCandidates(
	repository: string,
	scopePath: string,
	files: readonly AposdFile[],
): MineCandidate[] {
	const units = files
		.flatMap((file) => depthUnits(file))
		.filter(
			(u) =>
				u.kind === "class" &&
				u.interfaceCost >= APOSD_THRESHOLDS.depthMinInterface &&
				u.body > 0 &&
				u.ratio !== null,
		);
	const suspects = lowestShare(units, LOWEST_SHARE, (u) => u.ratio ?? 0);
	return units.map((u) => {
		const text = (u.file.file.text ?? "").split(/\r?\n/);
		const { start, end } = { start: u.range.start.line, end: u.range.end.line };
		const total = end - start + 1;
		const shown = Math.min(total, SHALLOW_LINES);
		const header = `class ${u.name}: ${u.callables} public methods; ${u.requiredParams} required and ${u.optionalParams} optional parameters; ${u.attributes} attributes; body ${u.body} sloc`;
		const body = numbered(text, start, start + shown - 1);
		if (total > shown) body.push(`      | … ${total - shown} more lines omitted`);
		const path = `${scopePath}/${u.file.file.path}`;
		return {
			id: candidateId(repository, path, start, "aposd.shallow-module"),
			repository,
			kind: "aposd.shallow-module" as const,
			path,
			startLine: start,
			endLine: end,
			stratum: suspects.has(u) ? ("suspect" as const) : ("other" as const),
			excerpt: [header, ...body].join("\n"),
		};
	});
}

const CONSTANT_RETURN =
	/^return(?: (?:None|True|False|NotImplemented|-?[0-9][0-9._a-zA-Z]*|''|""|\[ \]|\{ \}|\( \)|(?:b|r|f)?(?:'[^']*'|"[^"]*")))?$/;

/** Broad by type (bare, Exception, BaseException) or by body (pass, continue, return a constant). */
export function isBroadHandler(handler: HandlerFact): boolean {
	const type = handler.exceptionType;
	const catchAll =
		type === null ||
		type
			.replace(/[\s()]/g, "")
			.split(",")
			.some((p) => ["Exception", "BaseException"].includes(p.split(".").at(-1) ?? p));
	const body = handler.bodyKey.replace(/^:\s*/, "").trim();
	return catchAll || body === "pass" || body === "continue" || CONSTANT_RETURN.test(body);
}

function exceptionExcerpt(file: AposdFile, broad: number): string {
	const lines = (file.file.text ?? "").split(/\r?\n/);
	const tries = file.facts.tries;
	const out: string[] = [
		`module: ${tries.length} try statements; ${broad} broad handlers; ${file.file.executableLines.code} sloc`,
	];
	for (const [i, attempt] of tries.entries()) {
		const { start, end } = { start: attempt.range.start.line, end: attempt.range.end.line };
		const shown = Math.min(end - start + 1, TRY_LINES);
		if (out.length - 1 + shown + 1 > TRY_TOTAL_LINES) {
			out.push(`      | … ${tries.length - i} further try statements not shown`);
			break;
		}
		if (i > 0) out.push("      | ⋮");
		out.push(...numbered(lines, start, start + shown - 1));
		if (end - start + 1 > shown) out.push(`      | … ${end - start + 1 - shown} more lines`);
	}
	return out.join("\n");
}

function exceptionCandidates(
	repository: string,
	scopePath: string,
	files: readonly AposdFile[],
): MineCandidate[] {
	const modules = files
		.filter((f) => f.facts.tries.length >= 2)
		.map((file) => ({
			file,
			broad: file.facts.tries.flatMap((t) => t.handlers).filter(isBroadHandler).length,
		}));
	const withBroad = modules.filter((m) => m.broad > 0);
	const top = new Set(
		[...withBroad]
			.sort(
				(a, b) =>
					b.broad - a.broad ||
					b.file.facts.tries.length - a.file.facts.tries.length ||
					a.file.file.path.localeCompare(b.file.file.path),
			)
			.slice(0, withBroad.length === 0 ? 0 : Math.max(1, Math.ceil(withBroad.length * TOP_SHARE))),
	);
	return modules.map((m) => {
		const path = `${scopePath}/${m.file.file.path}`;
		const first = m.file.facts.tries[0];
		const last = m.file.facts.tries.at(-1);
		const startLine = first?.range.start.line ?? 1;
		return {
			id: candidateId(repository, path, startLine, "aposd.exception-density"),
			repository,
			kind: "aposd.exception-density" as const,
			path,
			startLine,
			endLine: last?.range.end.line ?? startLine,
			stratum: top.has(m) ? ("suspect" as const) : ("other" as const),
			excerpt: exceptionExcerpt(m.file, m.broad),
		};
	});
}

/** Candidates of both kinds from one pinned scope; `scopePath` prefixes the shown path. */
export async function mineScope(
	repository: string,
	root: string,
	scopePath: string,
): Promise<MineCandidate[]> {
	const inventory = await buildSyntaxInventory(await discoverSourceInventory(root));
	const files: AposdFile[] = inventory.files.filter(isProductionPython).map((file) => ({
		file,
		sourceSet: "production",
		facts: pythonAposdFacts(file.parserTree, file.text ?? "", file.executableLineKinds),
		commitShare: null,
	}));
	return [
		...shallowCandidates(repository, scopePath, files),
		...exceptionCandidates(repository, scopePath, files),
	];
}
