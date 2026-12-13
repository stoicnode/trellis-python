import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditWorkspace } from "../../audit/index.ts";
import type { AuditReport, Finding } from "../../contract/index.ts";
import { cleanupRoots, roots } from "../../metrics/aposd-fixtures.ts";
import { renderReviewMarkdown, renderReviewTerminal } from "../render.ts";
import { runReview } from "../review.ts";
import { decide } from "../rules.ts";
import { DEFAULT_RULES } from "../rules-default.ts";
import { createHttpJevClient, type JevClient } from "./client.ts";
import { type JevPacket, withinCap } from "./packet.ts";
import { JEV_RUBRIC_VERSION, jevQuestionsFor } from "./questions.ts";
import { partialShown, preambleCounts, triagePriority, triageSpans } from "./triage-facts.ts";

cleanupRoots();

describe("default rules for triaged kinds", () => {
	test("ask a model only about needs-model findings and keep flags advisory", () => {
		for (const kind of ["aposd.shallow-module", "aposd.exception-density"]) {
			expect(decide(kind, { triage: "needs-model" }, DEFAULT_RULES)).toMatchObject({
				outcome: "ask-jev",
			});
			expect(decide(kind, { triage: "flag" }, DEFAULT_RULES).outcome).toBe("non-blocking");
			expect(decide(kind, {}, DEFAULT_RULES).rule).toBeNull();
		}
	});
});

const thinClass = (name: string, methods: number): string =>
	[
		`class ${name}:`,
		"    def __init__(self, a):",
		"        self._a = a",
		...Array.from(
			{ length: methods },
			(_, i) => `    def m${i}(self):\n        return self._a + ${i}`,
		),
		"",
	].join("\n");

async function reviewRoot(files: Record<string, string>, config = ""): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-triage-"));
	roots.push(root);
	await writeFile(join(root, "trellis.yaml"), `aposd:\n  enabled: true\n${config}`);
	for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
	await writeFile(join(root, "report.json"), JSON.stringify(await auditWorkspace(root)));
	return root;
}

async function packetsOf(root: string, jev: Parameters<typeof runReview>[1] = {}) {
	const result = await runReview(join(root, "report.json"), {
		root,
		jev: { dryRun: true },
		...jev,
	});
	if (result.jev?.state !== "dry-run") throw new Error("expected a dry run");
	return result.jev;
}

describe("jev packets for triaged findings", () => {
	test("send the chosen spans with a neutral preamble of counts and no path", async () => {
		const root = await reviewRoot({ "box.py": thinClass("Box", 3) });
		const { packets } = await packetsOf(root);
		const packet = packets.find((p) => p.kind === "aposd.shallow-module");
		expect(packet?.preamble).toEqual({ I: 3, thin: 3, P: 0, delegating: 0 });
		expect(packet?.record.excerpts[0]?.text).toContain("class Box:");
		expect(JSON.stringify(packet?.record)).not.toContain("box.py");
		const asked = jevQuestionsFor("aposd.shallow-module", packet?.preamble ?? null);
		expect(asked?.problem.instructions).toStartWith(
			"Computed, do not re-judge: 3 public methods; 3 are three lines or fewer with no branch. Judge only this:",
		);
		expect(asked?.problem.instructions).not.toContain("Box");
		// zero counts are left out, and no claim about what the class is
		expect(asked?.problem.instructions).not.toMatch(
			/pass-through|held object|subclass|Protocol|record/,
		);
	});

	test("ask on the code alone when the preamble is off, under a different packet id", async () => {
		const root = await reviewRoot({ "box.py": thinClass("Box", 3) });
		const withPreamble = (await packetsOf(root)).packets[0];
		const without = (await packetsOf(root, { jev: { dryRun: true, preamble: false } })).packets[0];
		expect(without?.preamble).toBeNull();
		expect(without?.id).not.toBe(withPreamble?.id);
		expect(jevQuestionsFor("aposd.shallow-module")?.problem.instructions).toStartWith(
			"The excerpt is one Python class.",
		);
	});

	test("send the density question with the counts that triggered the band and no zeros", () => {
		const asked = jevQuestionsFor("aposd.exception-density", {
			H: 4,
			handlerFunctions: 2,
			default: 0,
			silentBroad: 2,
			broadSuppress: 0,
			translation: 3,
			targets: 2,
			raiseSites: 0,
		});
		expect(asked?.problem.instructions).toStartWith(
			"Computed, do not re-judge: 4 handlers in 2 functions; 2 catch Exception or everything and do nothing with it; 3 raise one of the module's own exception types (2 distinct). Judge only this:",
		);
		expect(asked?.problem.instructions).not.toContain("0 ");
		expect(JEV_RUBRIC_VERSION).toBe("trellis-aposd-jev-v5");
	});

	test("state only counts that are true of the class", async () => {
		const method = (n: string) => `    def ${n}(self, k):\n        return self._i.${n}(k)`;
		const source = [
			"class W:",
			"    def __init__(self, i):",
			"        self._i = i",
			...["a", "b", "c"].map(method),
			"    def d(self, k):",
			"        if k:",
			"            return 1",
			"        return 2",
			"",
		].join("\n");
		const root = await reviewRoot({ "w.py": source });
		const report = JSON.parse(await readFile(join(root, "report.json"), "utf8")) as AuditReport;
		const found = report.findings.find((f) => f.kind === "aposd.shallow-module");
		const counts = found === undefined ? null : preambleCounts(found);
		const text = jevQuestionsFor("aposd.shallow-module", counts)?.problem.instructions;
		// four public methods, three of them thin forwarders (the fourth branches)
		expect(counts).toEqual({ I: 4, thin: 3, P: 3, delegating: 3 });
		expect(text).toContain("4 public methods; 3 are three lines or fewer with no branch;");
		expect(text).toContain("3 are pass-through");
		expect(text).toContain("3 call a held object and no method of their own class");
	});

	test("say how many functions are shown when the packet is partial", () => {
		const asked = jevQuestionsFor(
			"aposd.exception-density",
			{ H: 6, handlerFunctions: 6 },
			{ shown: 4, total: 6, unit: "functions" },
		);
		expect(asked?.problem.instructions).toContain("Showing 4 of 6 functions.");
		expect(jevQuestionsFor("aposd.exception-density", null)?.problem.instructions).not.toContain(
			"Showing",
		);
	});

	test("cap the packets per run, asking the highest priority first and listing the rest", async () => {
		const files = {
			"a.py": thinClass("Small", 3),
			"b.py": thinClass("Large", 5),
			"c.py": thinClass("Medium", 4),
		};
		const root = await reviewRoot(files, "review:\n  maxDecisionPackets: 2\n");
		const jev = await packetsOf(root);
		expect(jev.packets.map((p) => p.path).sort()).toEqual(["b.py", "c.py"]);
		expect(jev.skipped).toEqual(["a.py:1 (not asked: over the cap of 2 decision packets per run)"]);
		const open = await packetsOf(await reviewRoot(files));
		expect(open.packets).toHaveLength(3);
	});

	test("do not count truncated or cached packets against the cap, and leave other kinds uncapped", () => {
		const packet = (id: string, over: Partial<JevPacket>): JevPacket => ({
			id,
			kind: "aposd.shallow-module",
			path: `${id}.py`,
			line: 1,
			truncated: false,
			record: { id, excerpts: [] },
			preamble: null,
			subject: null,
			partial: null,
			priority: 1,
			...over,
		});
		const packets = [
			packet("big", { truncated: true, priority: 99 }),
			packet("done", { priority: 50 }),
			packet("s1", { priority: 3 }),
			packet("s2", { priority: 2 }),
			packet("s3", { priority: 1 }),
			packet("d1", { kind: "aposd.exception-density", priority: 1000 }),
			packet("d2", { kind: "aposd.exception-density", priority: 900 }),
			packet("c1", { kind: "aposd.clone-co-change" }),
			packet("c2", { kind: "aposd.clone-co-change" }),
			packet("c3", { kind: "aposd.clone-co-change" }),
		];
		const { asked, overCap } = withinCap(packets, new Set(["done"]), 3);
		// kinds interleave by rank, so density's larger numbers do not crowd shallow out
		expect(overCap.map((p) => p.id)).toEqual(["s2", "s3"]);
		expect(asked.map((p) => p.id)).toEqual(["big", "done", "s1", "d1", "d2", "c1", "c2", "c3"]);
	});

	test("count a packet that is too large apart from the cap and from model uncertainty", async () => {
		const method = (n: string) => [
			`    def ${n}(self, x):`,
			...Array.from(
				{ length: 120 },
				(_, i) => `        value_${i} = x + ${i} + len("${"y".repeat(60)}")`,
			),
			`        return self._client.${n}(x)`,
		];
		const huge = [
			"class Huge:",
			"    def __init__(self, client):",
			"        self._client = client",
			...["a", "b", "c"].flatMap(method),
			"",
		].join("\n");
		const files = {
			"a.py": thinClass("One", 3),
			"b.py": thinClass("Two", 4),
			"c.py": thinClass("Three", 5),
			"h.py": huge,
		};
		const root = await reviewRoot(files, "review:\n  maxDecisionPackets: 2\n");
		const client: JevClient = {
			async ask(packets) {
				return {
					model: "m",
					answers: new Map(packets.map((p) => [p.id, { problem: 0.5, evidence: 0.9 }])),
					usage: { inputTokens: 1, outputTokens: 1, cost: 0 },
				};
			},
		};
		const result = await runReview(join(root, "report.json"), { root, jev: { client } });
		const jev = result.jev;
		if (jev?.state !== "complete") throw new Error("expected a complete run");
		const tooLarge = jev.verdicts.filter((v) => v.reason !== undefined);
		// two thin classes asked under the cap of two; the huge class is not sent and not counted
		expect(tooLarge.map((v) => v.path)).toEqual(["h.py"]);
		expect(jev.verdicts.filter((v) => v.reason === undefined)).toHaveLength(2);
		expect(jev.notAsked).toBe(1);
		const line =
			"0 supports, 0 contradicts, 2 uncertain, 1 not asked (cap), 1 not sent (too large)";
		expect(renderReviewTerminal(result)).toContain(line);
		expect(renderReviewMarkdown(result)).toContain(line);
	});

	test("send the preamble counts in the request to the decision model", async () => {
		const root = await reviewRoot({ "box.py": thinClass("Box", 3) });
		const bodies: { questions: Record<string, { instructions: string }> }[] = [];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				bodies.push((await request.json()) as (typeof bodies)[number]);
				return Response.json({
					model: "m",
					answers: {},
					usage: { input_tokens: 1, output_tokens: 1 },
				});
			},
		});
		try {
			const client = createHttpJevClient({
				apiKey: "k",
				endpoint: `http://localhost:${server.port}/`,
			});
			const { packets } = await packetsOf(root);
			await client.ask(packets as JevPacket[]);
		} finally {
			server.stop(true);
		}
		const text = Object.values(bodies[0]?.questions ?? {})
			.map((q) => q.instructions)
			.join("\n");
		expect(text).toContain("Computed, do not re-judge: 3 public methods");
	});
});

describe("triage facts of a finding", () => {
	const finding = (kind: string, facts: Record<string, unknown>): Finding => ({
		kind,
		path: "m.py",
		range: { start: { line: 1 }, end: { line: 2 } },
		summary: "s",
		facts,
	});

	test("reads spans, partial, counts and priority defensively", () => {
		const density = finding("aposd.exception-density", {
			densityFacts: { handlers: 4, silentBroadHandlers: 2, translationTargets: "x" },
			packetSpans: [{ startLine: 3, endLine: 9 }, { startLine: "x" }, 7],
			packetPartial: { shown: 4, total: 6, unit: "functions" },
			triagePriority: 5,
		});
		expect(triageSpans(density)).toEqual([{ path: "m.py", from: 3, to: 9 }]);
		expect(preambleCounts(density)).toMatchObject({ H: 4, silentBroad: 2, targets: 0 });
		expect(partialShown(density)).toEqual({ shown: 4, total: 6, unit: "functions" });
		expect(triagePriority(density)).toBe(5);
		const plain = finding("aposd.clone-co-change", { packetSpans: [{ startLine: 1, endLine: 2 }] });
		expect(triageSpans(plain)).toEqual([]);
		expect(preambleCounts(plain)).toBeNull();
		expect(partialShown(plain)).toBeNull();
		expect(triagePriority(plain)).toBe(0);
	});
});

describe("no-model invariant", () => {
	const src = join(import.meta.dir, "../..");
	const SPECIFIER = /(?:from|import)\s*\(?\s*["'](\.[^"']*)["']/g;

	/** Every file reachable from `entry` through relative imports. */
	function reachable(entry: string, seen = new Set<string>()): Set<string> {
		if (seen.has(entry)) return seen;
		seen.add(entry);
		for (const match of readFileSync(entry, "utf8").matchAll(SPECIFIER)) {
			const target = join(dirname(entry), match[1] ?? "");
			if (existsSync(target) && target.endsWith(".ts")) reachable(target, seen);
		}
		return seen;
	}

	function filesUnder(dir: string): string[] {
		return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) return filesUnder(full);
			return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [full] : [];
		});
	}

	test("keeps the audit path from reaching the review model stages, directly or transitively", () => {
		const offenders: string[] = [];
		for (const dir of ["metrics", "audit", "analysis", "python"])
			for (const file of filesUnder(join(src, dir)))
				for (const reached of reachable(file))
					if (/\/review\/(jev|haiku)\//.test(reached)) offenders.push(`${file} -> ${reached}`);
		expect(offenders).toEqual([]);
	});
});
