import { describe, expect, test } from "bun:test";
import {
	DEEP,
	density,
	FORWARDER,
	forwarders,
	MIDDLE,
	mixed,
	plainFunction,
	reader,
	realMethods,
	run,
	shallow,
	wrapped,
} from "./design-fix.fixtures.ts";
import { DESIGN_MARGIN } from "./design-fix.ts";

describe("the verdict ignores the triage band", () => {
	test("calls a clear improvement a fix although triage still flags the unit", async () => {
		const result = await shallow(forwarders(12), { "w.py": `${forwarders(12)}${realMethods(2)}` });
		expect(result.evidence.bandBefore).toBe("flag");
		expect(result.evidence.bandAfter).toBe("flag");
		expect(result.evidence.movement).toBe("better");
		expect(result.category).toBe("fixed");
		expect(result.packet).toBeNull();
	});

	test("treats a still-flagged case and an exempt control alike in both directions", async () => {
		const flagged = await shallow(forwarders(12), { "w.py": `${forwarders(12)}${realMethods(2)}` });
		const exempt = await shallow(MIDDLE, { "w.py": DEEP });
		expect(flagged.evidence.bandAfter).toBe("flag");
		expect(exempt.evidence.bandAfter).toBe("exempt");
		expect([flagged.category, exempt.category]).toEqual(["fixed", "fixed"]);
		const flaggedBack = await shallow(`${forwarders(12)}${realMethods(2)}`, {
			"w.py": forwarders(12),
		});
		const exemptBack = await shallow(DEEP, { "w.py": FORWARDER });
		expect(flaggedBack.evidence.bandBefore).toBe("flag");
		expect(exemptBack.evidence.bandBefore).toBe("exempt");
		expect([flaggedBack.category, exemptBack.category]).toEqual(["worsened", "worsened"]);
	});

	test("asks about a near-margin improvement whatever the band", async () => {
		const result = await shallow(forwarders(12), { "w.py": `${forwarders(12)}${realMethods(1)}` });
		expect(result.evidence.movement).toBe("near-better");
		expect(result.category).toBe("ambiguous");
		const dense = await density9();
		expect(dense.evidence.movement).toBe("near-better");
		expect(dense.category).toBe("ambiguous");
		expect(dense.packet).not.toBeNull();
	});
});

const density9 = () => density(mixed(9, 0), { "m.py": mixed(8, 1) });

describe("fixed does not fire on non-design changes", () => {
	test("calls a renamed and moved class an unrelated change, not Inline Class", async () => {
		const result = await shallow(FORWARDER, {
			"moved.py": FORWARDER.replace("class Wrap", "class Relay"),
		});
		expect(result.evidence.outcome).toBe("merged");
		expect(result.category).toBe("unrelated-change");
		expect(result.evidence.latestPath).toBe("moved.py");
		expect(result.evidence.note).toContain("renamed or moved copy");
	});

	test("still calls a class spread into an existing class a fix", async () => {
		const host = "class Host:\n    def go(self):\n        return 1\n";
		const result = await run(
			"shallow-module",
			"Wrap",
			{ "w.py": FORWARDER, "host.py": host },
			{ "host.py": `${host}${FORWARDER.split("\n").slice(1).join("\n")}` },
		);
		expect(result.category).toBe("fixed");
		expect(result.evidence.latestPath).toBe("host.py");
	});

	test("does not read a file split as consolidated handlers", async () => {
		const split = await density(mixed(8, 0), {
			"m.py": mixed(2, 6),
			"n.py": [3, 4, 5, 6, 7].map(reader).join("\n\n"),
		});
		expect(split.evidence.movement).toBe("better");
		expect(split.category).toBe("unrelated-change");
		expect(split.evidence.note).toContain("reappear in other files");
		const dropped = await density(mixed(8, 0), { "m.py": mixed(2, 6) });
		expect(dropped.category).toBe("fixed");
	});

	test("matches a split by handler function name when the handler text changed", async () => {
		const renamedBody = reader(7).replace("return None", "return ''");
		const result = await density(mixed(8, 0), { "m.py": mixed(0, 8), "n.py": renamedBody });
		expect(result.category).toBe("fixed");
		const names = [0, 1, 2, 3, 4, 5, 6, 7]
			.map((i) => reader(i).replace("return None", "return ''"))
			.join("\n\n");
		const split = await density(mixed(8, 0), { "m.py": mixed(0, 8), "n.py": names });
		expect(split.category).toBe("unrelated-change");
	});

	test("does not read a reformat as a design change in either direction", async () => {
		const tight = await shallow(forwarders(12), { "w.py": wrapped(12) });
		const loose = await shallow(wrapped(12), { "w.py": forwarders(12) });
		const [a, b] = [tight.evidence, loose.evidence];
		expect((a.after ?? 0) / (a.before ?? 1)).toBeGreaterThanOrEqual(1 + DESIGN_MARGIN);
		expect((b.before ?? 0) / (b.after ?? 1)).toBeGreaterThanOrEqual(1 + DESIGN_MARGIN);
		expect([tight.category, loose.category]).toEqual(["unrelated-change", "unrelated-change"]);
		expect([a.movement, b.movement]).toEqual(["flat", "flat"]);
	});

	test("needs the handler count itself to fall by the margin", async () => {
		const result = await density(mixed(8, 0), { "m.py": mixed(7, 10) });
		expect(result.evidence.after).toBeLessThan((result.evidence.before ?? 0) / (1 + DESIGN_MARGIN));
		expect(result.category).toBe("unrelated-change");
		expect((await density(mixed(8, 0), { "m.py": mixed(6, 12) })).category).toBe("fixed");
	});

	test("does not call added handlers worsened when the count barely rose", async () => {
		const result = await density(mixed(8, 8), { "m.py": mixed(9, 0) });
		expect(result.evidence.movement).toBe("flat");
		expect(result.category).toBe("unrelated-change");
	});
});

describe("guards flatten only what they should", () => {
	test("counts forwarders turned into methods with private helpers as deepening", async () => {
		const deepened = Array.from(
			{ length: 4 },
			(_, i) =>
				`\n    def m${i}(self, v):\n        rows = self._rows${i}(v)\n        total = 0\n        for r in rows:\n            total += r\n        return total\n\n    def _rows${i}(self, v):\n        out = []\n        for i in self.x.items(v):\n            out.append(i)\n        return out\n`,
		).join("");
		const result = await shallow(forwarders(4), {
			"w.py": `class Wrap:\n    def __init__(self, x):\n        self.x = x\n${deepened}`,
		});
		expect(result.evidence.movement).toBe("better");
		expect(result.category).toBe("fixed");
	});

	test("names the guard that flattened a crossing", async () => {
		const result = await shallow(forwarders(12), { "w.py": wrapped(12) });
		expect(result.category).toBe("unrelated-change");
		expect(result.evidence.note).toContain("reformat guard");
	});

	test("does not read common function names defined elsewhere as a move", async () => {
		const pad = [0, 1, 2, 3, 4, 5, 6, 7].map(plainFunction).join("\n\n");
		const names = `${[0, 1, 2, 3, 4, 5, 6, 7]
			.map((i) => reader(i).replace(`read_${i}`, `run${i}`))
			.join("\n\n")}\n\n${pad}`;
		const other = [0, 1, 2, 3].map((i) => `def run${i}():\n    return ${i}\n`).join("\n");
		const kept = `${[4, 5, 6, 7].map((i) => reader(i).replace(`read_${i}`, `run${i}`)).join("\n\n")}\n\n${pad}`;
		const fixed = await run(
			"exception-density",
			"module",
			{ "m.py": names, "o.py": other },
			{ "m.py": kept, "o.py": other },
		);
		expect(fixed.category).toBe("fixed");
		const moved = await run(
			"exception-density",
			"module",
			{ "m.py": names },
			{
				"m.py": kept,
				"n.py": [0, 1, 2, 3]
					.map((i) => reader(i).replace(`read_${i}`, `run${i}`).replace("return None", "return ''"))
					.join("\n\n"),
			},
		);
		expect(moved.category).toBe("unrelated-change");
	});

	test("does not call an unlocatable merge a fix when a new class holds the body", async () => {
		const result = await shallow(FORWARDER, {
			"moved.py": FORWARDER.replace("class Wrap", "class Relay"),
			"other.py": "x = 1\n",
		});
		expect(result.category).toBe("unrelated-change");
	});
});
