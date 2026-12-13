import { describe, expect, test } from "bun:test";
import type { HaikuFinding } from "./haiku/verify.ts";
import type { JevPacket } from "./jev/packet.ts";
import { JEV_THRESHOLDS, type JevVerdict, type JevVerdictLabel } from "./jev/stage.ts";
import { renderReviewMarkdown, renderReviewTerminal } from "./render.ts";
import type { ReviewResult } from "./review.ts";

const finding = (over: Partial<ReviewResult["findings"][number]> = {}) => ({
	kind: "aposd.pass-through-class",
	path: "w.py",
	line: 3,
	ownerKey: null,
	summary: "forwarders",
	outcome: "blocking" as const,
	rule: "block-class",
	cost: "3 | forwarders",
	demoted: null,
	trail: [],
	priority: 1,
	...over,
});

const base = (over: Partial<ReviewResult> = {}): ReviewResult => ({
	version: "1",
	inputs: { reportIdentity: null, head: null, base: null },
	warnings: [],
	ruleDigest: "abc",
	gate: null,
	designNote: null,
	ledger: null,
	changeItems: [],
	findings: [],
	ruff: null,
	jev: null,
	haiku: null,
	priorityBasis: "commit-share",
	counts: {
		blocking: 1,
		"ask-agent": 0,
		"ask-jev": 0,
		"non-blocking": 0,
		dismiss: 1,
		changeBlocking: 1,
	},
	...over,
});

const usage = { inputTokens: 1, outputTokens: 2, cost: 0.5, costEstimated: true };

describe("review rendering", () => {
	test("renders gate, change blockers, findings and omits dismissed ones in the terminal", () => {
		const text = renderReviewTerminal(
			base({
				gate: {
					status: "gated",
					reasons: ["a", "b"],
					pythonFiles: 1,
					changedLines: 9,
					surfaceDelta: [],
				},
				changeItems: [
					{ kind: "missing-design-note", outcome: "blocking", path: "x.py", cost: "no note" },
					{ kind: "missing-design-note", outcome: "blocking", path: null, cost: "none" },
				],
				findings: [
					finding(),
					finding({ outcome: "dismiss", path: "gone.py" }),
					finding({ rule: null, cost: null }),
				],
				priorityBasis: "uniform",
			}),
		);
		expect(text).toContain("gate: gated (a; b)");
		expect(text).toContain("BLOCKING missing-design-note x.py: no note");
		expect(text).toContain("BLOCKING missing-design-note: none");
		expect(text).toContain("[no rule] forwarders");
		expect(text).not.toContain("gone.py");
		expect(text).toContain("priority: uniform");
	});

	test("renders ruff evidence in each state", () => {
		const counts = { naming: 1, annotations: 2, docstrings: 3, "commented-out-code": 4 };
		const done = renderReviewTerminal(
			base({
				ruff: { state: "complete", version: "0.9", select: "N", files: 2, items: [], counts },
			}),
		);
		expect(done).toContain(
			"ruff 0.9 (unscored, 2 files): 1 naming, 2 annotations, 3 docstrings, 4 commented-out code",
		);
		const off = renderReviewTerminal(base({ ruff: { state: "unavailable", reason: "no ruff" } }));
		expect(off).toContain("ruff: unavailable (no ruff)");
	});

	test("renders jev evidence for unavailable, dry-run and answered states", () => {
		expect(
			renderReviewTerminal(base({ jev: { state: "unavailable", reason: "no key" } })),
		).toContain("jev: unavailable (no key)");
		const packet = (truncated: boolean): JevPacket => ({
			id: "p",
			kind: "aposd.shallow-module",
			path: "a.py",
			line: 1,
			truncated,
			record: { id: "p", excerpts: [] },
			preamble: null,
			subject: null,
			partial: null,
			priority: 0,
		});
		const dry = renderReviewTerminal(
			base({
				jev: {
					state: "dry-run",
					model: "m",
					rubric: "r",
					packets: [packet(false), packet(true)],
					skipped: [],
					notAsked: 2,
				},
			}),
		);
		expect(dry).toContain(
			"1 packets would be sent to m (nothing sent), 2 not asked (cap), 1 not sent (too large)",
		);
		const verdict = (v: JevVerdictLabel, reason?: string): JevVerdict => ({
			packetId: "p",
			kind: "aposd.shallow-module",
			path: "a.py",
			line: 1,
			verdict: v,
			problem: null,
			evidence: null,
			cached: false,
			...(reason === undefined ? {} : { reason }),
		});
		const done = renderReviewTerminal(
			base({
				jev: {
					state: "incomplete",
					model: "m",
					rubric: "r",
					thresholds: JEV_THRESHOLDS,
					verdicts: [
						verdict("supports"),
						verdict("contradicts"),
						verdict("uncertain"),
						verdict("uncertain", "big"),
					],
					skipped: [],
					usage: { inputTokens: 1, outputTokens: 1, cost: 0 },
					elapsedMs: 1500,
					notAsked: 0,
					reason: "stopped",
				},
			}),
		);
		expect(done).toContain(
			"1 supports, 1 contradicts, 1 uncertain, 0 not asked (cap), 1 not sent (too large), 1.5s (stopped)",
		);
	});

	test("renders haiku evidence and lists verified findings with control characters cleaned", () => {
		const f: HaikuFinding = {
			category: "design-it-twice",
			path: "a.py",
			line: 2,
			quote: "q",
			explanation: "bad\u0007  | thing",
		};
		const done = renderReviewTerminal(
			base({
				haiku: {
					state: "complete",
					model: "g",
					rubric: "r",
					requests: 2,
					cachedRequests: 1,
					resolvedModels: ["claude-haiku-9"],
					findings: [f],
					unverifiedDropped: 1,
					skipped: ["s"],
					usage,
					elapsedMs: 2000,
					reason: "partial\u0001",
				},
			}),
		);
		expect(done).toContain("2 requests");
		expect(done).toContain("(1 cached)");
		expect(done).toContain("haiku g [ran claude-haiku-9]");
		expect(done).toContain("up to $0.50000, 2.0s (partial)");
		expect(done).toContain("HAIKU a.py:2 design-it-twice: bad | thing");
		const dry = renderReviewTerminal(
			base({
				haiku: {
					state: "dry-run",
					model: "g",
					rubric: "r",
					requests: [{ kind: "pair", files: ["a.py", "b.py"], estimatedTokens: 1 }],
					skipped: [],
				},
			}),
		);
		expect(dry).toContain("1 requests would be sent to g (nothing sent): a.py + b.py");
		expect(
			renderReviewTerminal(base({ haiku: { state: "unavailable", reason: "nokey" } })),
		).toContain("haiku: unavailable (nokey)");
	});

	test("renders markdown with escaped pipes, blockers and evidence", () => {
		const f: HaikuFinding = {
			category: "design-it-twice",
			path: "a.py",
			line: 2,
			quote: "q",
			explanation: "x|y",
		};
		const md = renderReviewMarkdown(
			base({
				gate: {
					status: "exempt",
					reasons: ["small"],
					pythonFiles: 1,
					changedLines: 1,
					surfaceDelta: [],
				},
				changeItems: [
					{ kind: "missing-design-note", outcome: "blocking", path: "x.py", cost: "no note" },
					{ kind: "missing-design-note", outcome: "blocking", path: null, cost: "none" },
				],
				findings: [finding(), finding({ rule: null, cost: null })],
				ruff: { state: "not-applicable", reason: "none" },
				jev: { state: "unavailable", reason: "k" },
				haiku: {
					state: "incomplete",
					model: "g",
					rubric: "r",
					requests: 1,
					cachedRequests: 0,
					resolvedModels: [],
					findings: [f],
					unverifiedDropped: 0,
					skipped: [],
					usage: { ...usage, cost: 0 },
					elapsedMs: 100,
				},
			}),
		);
		expect(md).toContain("**Gate:** exempt: small.");
		expect(md).toContain("## Change-level blockers");
		expect(md).toContain("- **missing-design-note** `x.py`: no note");
		expect(md).toContain("3 \\| forwarders");
		expect(md).toContain("| none | forwarders |");
		expect(md).toContain("Evidence: ruff: not-applicable (none).");
		expect(md).toContain("- `a.py:2` design-it-twice: x\\|y");
		expect(renderReviewMarkdown(base())).not.toContain("Change-level blockers");
	});
});
