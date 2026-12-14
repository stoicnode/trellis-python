import { describe, expect, test } from "bun:test";
import {
	DEEP,
	density,
	FORWARDER,
	handlers,
	MIDDLE,
	PLAIN,
	shallow,
	side,
} from "./design-fix.fixtures.ts";
import {
	categoriseDesignFix,
	DESIGN_MARGIN,
	guarded,
	type Measured,
	movement,
	packetsJsonl,
	SNIPPET_LINES,
	verdict,
} from "./design-fix.ts";

describe("movement", () => {
	test("reads the margin in both directions from one constant", () => {
		expect(DESIGN_MARGIN).toBe(0.25);
		expect(movement(1, 1.25, "higher")).toBe("better");
		expect(movement(1, 1.15, "higher")).toBe("near-better");
		expect(movement(1, 1.05, "higher")).toBe("flat");
		expect(movement(1, 0.8, "higher")).toBe("worse");
		expect(movement(0.1, 0.08, "lower")).toBe("better");
		expect(movement(0.1, 0.125, "lower")).toBe("worse");
	});

	test("handles a zero metric without dividing by it", () => {
		expect(movement(0, 0, "lower")).toBe("flat");
		expect(movement(0, 0.1, "lower")).toBe("worse");
		expect(movement(0.1, 0, "lower")).toBe("better");
		expect(movement(0, 2, "higher")).toBe("better");
	});

	test("reads the verdict from the movement alone, with no band argument", () => {
		expect(verdict("better")[0]).toBe("fixed");
		expect(verdict("near-better")[0]).toBe("ambiguous");
		expect(verdict("worse")[0]).toBe("worsened");
		expect(verdict("flat")[0]).toBe("unrelated-change");
		expect(verdict.length).toBe(1);
	});
});

describe("guarded", () => {
	const at = (count: number | null, shape: string | null): Measured => ({
		value: 0,
		count,
		shape,
		band: "exempt",
		path: "m.py",
	});

	test("lets a rate move only when its count moved the same way by the margin", () => {
		expect(guarded("better", at(8, null), at(6, null))).toBe("better");
		expect(guarded("better", at(8, null), at(7, null))).toBe("flat");
		expect(guarded("better", at(8, null), at(9, null))).toBe("flat");
		expect(guarded("near-better", at(9, null), at(8, null))).toBe("near-better");
		expect(guarded("near-better", at(10, null), at(10, null))).toBe("flat");
	});

	test("guards the worse side too: a rate only worsens when its count rose by the margin", () => {
		expect(guarded("worse", at(4, null), at(6, null))).toBe("worse");
		expect(guarded("worse", at(4, null), at(4, null))).toBe("flat");
		expect(guarded("worse", at(8, null), at(7, null))).toBe("flat");
		expect(guarded("worse", at(8, null), at(9, null))).toBe("flat");
	});

	test("needs the structure to have changed in either direction", () => {
		expect(guarded("better", at(null, "4/5/0"), at(null, "4/5/0"))).toBe("flat");
		expect(guarded("worse", at(null, "4/5/0"), at(null, "4/5/0"))).toBe("flat");
		expect(guarded("better", at(null, "4/5/0"), at(null, "2/3/0"))).toBe("better");
		expect(guarded("flat", at(null, "4/5/0"), at(null, "2/3/0"))).toBe("flat");
	});
});

describe("shallow-module design fix", () => {
	test("calls a forwarder that became deep a fix with the band as evidence", async () => {
		const result = await shallow(FORWARDER, { "w.py": DEEP });
		expect(result.category).toBe("fixed");
		expect(result.evidence.bandBefore).toBe("flag");
		expect(result.evidence.bandAfter).toBe("exempt");
		expect(result.evidence.before).toBeLessThan(result.evidence.after ?? 0);
		expect(result.packet).toBeNull();
	});

	test("applies the same rule to an exempt control that gets deeper", async () => {
		const result = await shallow(MIDDLE, { "w.py": DEEP });
		expect(result.evidence.bandBefore).toBe("exempt");
		expect(result.evidence.movement).toBe("better");
		expect(result.category).toBe("fixed");
	});

	test("calls a class that got shallower worsened", async () => {
		const result = await shallow(DEEP, { "w.py": FORWARDER });
		expect(result.category).toBe("worsened");
	});

	test("calls a class inlined into other code a fix with the absorbing file", async () => {
		const result = await shallow(FORWARDER, {
			"caller.py": `${FORWARDER.split("\n").slice(4).join("\n")}\nVALUE = 1\n`,
		});
		expect(result.category).toBe("fixed");
		expect(result.evidence.latestPath).toBe("caller.py");
		expect(result.evidence.note).toContain("Inline Class");
	});

	test("calls a deleted class with no absorbing code a removal", async () => {
		const result = await shallow(FORWARDER, { "other.py": "VALUE = 1\n" });
		expect(result.category).toBe("removed");
	});

	test("leaves an identical class unchanged", async () => {
		expect((await shallow(FORWARDER, { "w.py": FORWARDER })).category).toBe("unchanged");
	});

	test("calls growth that keeps the ratio an unrelated change", async () => {
		const grown = `${FORWARDER}
    def e(self, v):
        return self.x.e(v)
`;
		const result = await shallow(FORWARDER, { "w.py": grown });
		expect(result.category).toBe("unrelated-change");
		expect(result.evidence.movement).toBe("flat");
	});

	test("follows a class that moved to the only other file defining it", async () => {
		const result = await shallow(FORWARDER, { "moved.py": DEEP });
		expect(result.category).toBe("fixed");
		expect(result.evidence.latestPath).toBe("moved.py");
	});

	test("asks a model when the class survives but triage no longer records it", async () => {
		const result = await shallow(FORWARDER, {
			"w.py": `class Wrap(Base):\n    def a(self):\n        return 1\n`,
		});
		expect(result.category).toBe("ambiguous");
		expect(result.packet?.question).toBe(
			"Did this change fix a shallow class (an interface about as large as the work it hides)? Answer yes or no.",
		);
		expect(result.packet?.after?.text).toContain("class Wrap(Base)");
	});
});

describe("exception-density design fix", () => {
	test("calls consolidated handlers a fix", async () => {
		const result = await density(handlers(8), { "m.py": PLAIN });
		expect(result.category).toBe("fixed");
		expect(result.evidence.after).toBeLessThan(result.evidence.before ?? 0);
	});

	test("calls added handlers worsened", async () => {
		expect((await density(PLAIN, { "m.py": handlers(8) })).category).toBe("worsened");
	});

	test("does not count dilution by feature growth as a fix", async () => {
		const grown = `${handlers(4)}\n\n${Array.from({ length: 30 }, (_, i) => `def extra_${i}(a):\n    return a + ${i}`).join("\n\n")}\n`;
		const result = await density(handlers(4), { "m.py": grown });
		expect(result.category).toBe("unrelated-change");
	});

	test("follows a renamed module path", async () => {
		const result = await density(handlers(8), { "n.py": PLAIN }, new Map([["m.py", "n.py"]]));
		expect(result.category).toBe("fixed");
		expect(result.evidence.latestPath).toBe("n.py");
	});

	test("calls a deleted module a removal", async () => {
		expect((await density(handlers(8), { "x.py": "VALUE = 1\n" })).category).toBe("removed");
	});

	test("asks a model when a module is absorbed elsewhere and caps the snippets", async () => {
		const pin = `${handlers(14)}\n`;
		const result = await density(pin, { "other.py": `${pin}\nVALUE = 1\n` });
		expect(result.category).toBe("ambiguous");
		const packet = result.packet;
		expect(packet?.before.truncated).toBe(true);
		expect(packet?.before.text.split("\n")).toHaveLength(SNIPPET_LINES);
		expect(packet?.after?.path).toBe("other.py");
		const lines = packetsJsonl([result, await density(PLAIN, { "m.py": PLAIN })])
			.trim()
			.split("\n");
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] ?? "{}").owner).toBe("module");
		expect(packetsJsonl([])).toBe("");
	});
});

describe("unmeasurable units", () => {
	test("asks a model when the pin has no triage record for a changed unit", async () => {
		const before = await side({ "w.py": FORWARDER });
		const after = await side({ "w.py": DEEP });
		const result = categoriseDesignFix({
			unit: { repository: "r", kind: "shallow-module", path: "w.py", owner: "Wrap" },
			pin: before.tree,
			latest: after.tree,
			pinScan: { shallow: [], density: [] },
			latestScan: after.scan,
			renames: new Map(),
		});
		expect(result.category).toBe("ambiguous");
		expect(result.evidence.note).toContain("no triage record at the pin");
	});

	test("keeps an unrecorded but untouched unit unchanged", async () => {
		const only = await side({ "w.py": "class Wrap:\n    pass\n" });
		const result = categoriseDesignFix({
			unit: { repository: "r", kind: "shallow-module", path: "w.py", owner: "Wrap" },
			pin: only.tree,
			latest: only.tree,
			pinScan: only.scan,
			latestScan: only.scan,
			renames: new Map(),
		});
		expect(result.category).toBe("unchanged");
	});
});
