/**
 * Duplication detection (SPEC §5.3, trellis-6e4c) — trellis's own
 * normalized-token clone detector over the shared syntax inventory. No
 * runtime dependency: the pinned compiler's AST walk yields the token
 * stream, and detection uses bounded induced suffix sorting and LCP intervals over it.
 *
 * This module holds the detection **contract** (types, budgets, minimums)
 * and the token-stream collector; the matching engine lives in
 * `duplication-candidate.ts`, with the stable entry point in `duplication-detect.ts`
 * and bounded group finalization in `duplication-finalize.ts`.
 *
 * Documented semantics (fixed by the trellis-5a91 decision, SPEC §5.3):
 *
 * - **Token stream**: the leaf tokens of the shared `ts.SourceFile` in
 *   document order (comments and trivia never appear; the end-of-file
 *   token is dropped). A raw scanner loop is deliberately not used — it
 *   mis-tokenizes template literals without manual re-scan state.
 *   Python uses the same shared-parse principle; actual first-statement
 *   docstrings are omitted while suite markers retain structural boundaries.
 * - **Normalization**: every identifier maps to one placeholder, every
 *   literal (string, numeric, bigint, regex, template part) maps to one
 *   placeholder; all other tokens keep their `SyntaxKind`. This detects
 *   exact (type-1) and identifier/literal-renamed (type-2) clones. Near
 *   clones (type-3) are out of scope: a divergence splits a match into
 *   maximal exact-normalized runs, each reported independently.
 * - **Minimum clone size** (calibrated by trellis-e924 against the fixed
 *   corpus in `corpus/`; see `docs/corpus-validation.md`):
 *   {@link DUPLICATION_MIN_TOKENS} normalized tokens **and**
 *   {@link DUPLICATION_MIN_LINES} lines, both required, per member.
 * - **Grouping**: a clone group is the set of ranges sharing one identical
 *   normalized token sequence (content identity), with at least two
 *   members after dropping same-file token-contained members; there is no
 *   transitive pairwise merging. A group whose every member is
 *   token-contained in members of other groups is subsumed and dropped
 *   (the shared region of two overlapping clones is not a third clone).
 *   Within-file repeats count as clones.
 * - **Ranges** are token-exact maximal runs; a reported line range may
 *   overhang a partial boundary line (accepted semantics, matching both
 *   jscpd engines).
 * - **Bounded feasibility**: {@link DuplicationBudget} declares a token
 *   count and a match-work budget; exhaustion trips `incomplete` with the
 *   reason — never a silent clean result.
 *
 * Detection runs **per source set** (the caller passes one set's streams);
 * token streams are never matched across sets. Ordering is deterministic:
 * groups and members are sorted by location, never by filesystem
 * enumeration or hash-map order.
 */
import ts from "typescript";
import type { Range, SourceSet } from "../contract/index.ts";
import { pythonTokens } from "../python/parser.ts";
import { type FileSyntax, positionAt } from "../syntax/index.ts";
import type { CloneTokenContext } from "../syntax/types.ts";
import type { SyntaxWork } from "../syntax/work.ts";
import { typeScriptCloneContext } from "./clone-context.ts";
import type { DuplicationPhase, DuplicationStop } from "./duplication-work.ts";

/**
 * Minimum normalized-token run for a clone member (SPEC §5.3). Calibrated
 * from 50 to 100 by trellis-e924: at 50 tokens the fixed corpus and the
 * trellis self-audit were dominated by idiomatic-structure matches (78 of
 * 124 trellis production groups were 50–74 tokens), while at 100 tokens
 * the surviving groups are true copy-paste — see `docs/corpus-validation.md`.
 */
export const DUPLICATION_MIN_TOKENS = 100;
/** Minimum line span for a clone member (SPEC §5.3). */
export const DUPLICATION_MIN_LINES = 3;

/** Declared resource budgets for one source set's detection run (SPEC §5.3). */
export interface DuplicationBudget {
	/** Maximum normalized tokens tokenized in one source set. */
	maxTokens: number;
	/** Maximum deterministic work units across the whole pipeline (v2, analyzer 0.2.3). */
	maxMatchWork: number;
}

/** Bounded input/work ceilings; callers may lower them, never disable or raise them.
 * Work-accounting v2 charges the complete pipeline, not legacy pair comparisons.
 * Numerical resource acceptance is docs/research/native-duplication/acceptance.md.
 */
export const DEFAULT_DUPLICATION_BUDGET: DuplicationBudget = {
	maxTokens: 2_000_000,
	maxMatchWork: 250_000_000,
};

/** Which budget tripped, and at what limit (SPEC §3.3 `incomplete` reason). */
export interface BudgetExhaustion {
	kind:
		| "token-count"
		| "match-work"
		| "stream-count"
		| "working-cells"
		| "group-count"
		| "occurrence-count"
		| "phase-work"
		| "cancelled";
	/** Present on work-accounting v2 failures; historical test references predate phases. */
	phase?: DuplicationPhase;
	limit: number;
}

/** The normalized token stream of one parsed file (see the module docblock). */
export interface TokenStream {
	/** Repo-relative POSIX path. */
	path: string;
	/** Owning package root from discovery. */
	packagePath: string;
	sourceSet: SourceSet;
	/** Normalized token kinds in document order. */
	kinds: number[];
	/** 1-based line of each token's start. */
	startLines: number[];
	/** 1-based line of each token's end. */
	endLines: number[];
	/** AST-derived source role for each token, when collected from parsed files. */
	contexts?: CloneTokenContext[];
	/** Original token kinds and half-open source offsets, when collected from parsed files. */
	rawKinds?: number[];
	startOffsets?: number[];
	endOffsets?: number[];
}

/** One member of a clone group: a token-exact maximal run, located by line range. */
export interface CloneMember {
	/** Repo-relative POSIX path. */
	path: string;
	/** 1-based line range (may overhang a partial boundary line — accepted semantics). */
	range: Range;
	/** Normalized tokens in the member run (equal across a group's members). */
	tokenCount: number;
	/** Line span of the range (`end - start + 1`). */
	lineCount: number;
}

/** A stable clone group: one identical normalized token sequence, ≥2 members. */
export interface CloneGroup {
	/** Stable identifier assigned after deterministic sorting (`clone-group-1`, …). */
	id: string;
	/** Normalized tokens per member run. */
	tokenCount: number;
	/** Members sorted by path, then start line, then end line. */
	members: CloneMember[];
}

/** The detection outcome for one source set. */
export interface CloneDetection {
	/** Surviving groups, sorted deterministically (see the module docblock). */
	groups: CloneGroup[];
	/** Normalized tokens tokenized in the set. */
	tokenCount: number;
	/** The budget that tripped, or `null` when detection ran to completion. */
	exhaustion: BudgetExhaustion | null;
}

/** Literal-like kinds that all normalize to one placeholder (SPEC §5.3). */
const LITERAL_KINDS = new Set<ts.SyntaxKind>([
	ts.SyntaxKind.StringLiteral,
	ts.SyntaxKind.NumericLiteral,
	ts.SyntaxKind.BigIntLiteral,
	ts.SyntaxKind.RegularExpressionLiteral,
	ts.SyntaxKind.NoSubstitutionTemplateLiteral,
	ts.SyntaxKind.TemplateHead,
	ts.SyntaxKind.TemplateMiddle,
	ts.SyntaxKind.TemplateTail,
]);

/** The one literal placeholder: every literal normalizes to `StringLiteral`. */
const LITERAL_PLACEHOLDER = ts.SyntaxKind.StringLiteral;

/** Normalize one token kind per the documented rules (module docblock). */
function normalizeKind(kind: ts.SyntaxKind): ts.SyntaxKind {
	if (LITERAL_KINDS.has(kind)) return LITERAL_PLACEHOLDER;
	return kind;
}

/**
 * Collect the normalized token stream of one parsed file. Iterative (an
 * explicit stack, so pathologically deep ASTs cannot overflow the call
 * stack); leaf tokens are visited in document order. The end-of-file token
 * is dropped so file-final clones are not artificially extended. Trivia never
 * enters the stream (SPEC §5.3): JSDoc comment subtrees are skipped and empty
 * `SyntaxList` containers (`()`, `{}`) are not tokens (token-stream `v2`,
 * trellis-57aa; `v1` counted both).
 */
export interface TokenCollectionWork extends SyntaxWork {
	/** Check the shared token ceiling and reserve kind, location and context slots before append. */
	token(): void;
}

/**
 * True for a childless node that is a real source token: not the end-of-file
 * marker and not an empty `SyntaxList`, a synthetic AST container.
 */
function isSourceToken(node: ts.Node): boolean {
	return node.kind !== ts.SyntaxKind.EndOfFileToken && node.kind !== ts.SyntaxKind.SyntaxList;
}

/** JSDoc comment subtrees are trivia (SPEC §5.3) and are never walked. */
function isTokenSubtree(node: ts.Node | undefined): node is ts.Node {
	return node !== undefined && !ts.isJSDoc(node);
}

function collectTokens(file: FileSyntax, work: TokenCollectionWork): TokenStream {
	if (file.language === "python") {
		const tokens = pythonTokens(
			file.parserTree,
			file.text ?? "",
			() => {
				work.token();
				work.charge(2 + 2 * Math.ceil(Math.log2(file.lines.total + 1)));
			},
			file.docstrings,
		);
		return {
			path: file.path,
			packagePath: file.packagePath,
			sourceSet: file.sourceSet,
			kinds: tokens.map((token) => token.kind),
			startLines: tokens.map((token) => token.startLine),
			endLines: tokens.map((token) => token.endLine),
			contexts: tokens.map((token) => token.context ?? "mixed-unknown"),
			rawKinds: tokens.map((token) => token.rawKind ?? token.kind),
			startOffsets: tokens.map((token) => token.from ?? 0),
			endOffsets: tokens.map((token) => token.to ?? 0),
		};
	}
	const sourceFile = file.sourceFile;
	const kinds: ts.SyntaxKind[] = [];
	const startLines: number[] = [];
	const endLines: number[] = [];
	const contexts: CloneTokenContext[] = [];
	const rawKinds: number[] = [];
	const startOffsets: number[] = [];
	const endOffsets: number[] = [];
	work.reserve(2);
	const stack: ts.Node[] = [sourceFile];
	while (stack.length > 0) {
		work.charge();
		work.release(2);
		const node = stack.pop();
		if (node === undefined) continue;
		const children = node.getChildren(sourceFile);
		if (children.length === 0) {
			if (!isSourceToken(node)) continue;
			work.token();
			work.charge(2 + 2 * Math.ceil(Math.log2(file.lines.total + 1)));
			kinds.push(normalizeKind(node.kind));
			startLines.push(positionAt(sourceFile, node.getStart(sourceFile)).line);
			endLines.push(positionAt(sourceFile, node.getEnd()).line);
			contexts.push(typeScriptCloneContext(node));
			rawKinds.push(node.kind);
			startOffsets.push(node.getStart(sourceFile));
			endOffsets.push(node.getEnd());
			continue;
		}
		for (let index = children.length - 1; index >= 0; index -= 1) {
			work.charge();
			const child = children[index];
			if (isTokenSubtree(child)) {
				work.reserve(2);
				stack.push(child);
			}
		}
	}
	return {
		path: file.path,
		packagePath: file.packagePath,
		sourceSet: file.sourceSet,
		kinds,
		startLines,
		endLines,
		contexts,
		rawKinds,
		startOffsets,
		endOffsets,
	};
}

const UNTRACKED_COLLECTION: TokenCollectionWork = {
	charge() {},
	reserve() {},
	release() {},
	token() {},
};

/** The unchanged collector entry point remains safe as an array-map callback. */
export function collectTokenStream(file: FileSyntax): TokenStream {
	return collectTokens(file, UNTRACKED_COLLECTION);
}

/** The same collector with candidate-owned operation and storage accounting. */
export function collectControlledTokens(file: FileSyntax, work: TokenCollectionWork): TokenStream {
	return collectTokens(file, work);
}

const EXHAUSTION_KINDS = {
	maxTokens: "token-count",
	maxMatchWork: "match-work",
	maxStreams: "stream-count",
	maxWorkingCells: "working-cells",
	maxGroups: "group-count",
	maxOccurrences: "occurrence-count",
	"phase-work": "phase-work",
	cancelled: "cancelled",
} as const;

/** Preserve familiar budget names while locating every v2 failure in its phase. */
export function locateBudgetExhaustion(stop: DuplicationStop | null): BudgetExhaustion | null {
	return stop === null
		? null
		: { kind: EXHAUSTION_KINDS[stop.kind], limit: stop.limit, phase: stop.phase };
}
