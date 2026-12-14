import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { triageRecordsIn } from "./aposd-triage.ts";
import {
	categoriseDesignFix,
	DESIGN_MARGIN,
	type DesignFix,
	movement,
	packetsJsonl,
	SNIPPET_LINES,
	verdict,
} from "./design-fix.ts";
import type { UnitKind } from "./survival.ts";
import { readPyTree } from "./survival-run.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function side(files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "design-fix-"));
	roots.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return { tree: await readPyTree(root), scan: await triageRecordsIn(root) };
}

const FORWARDER = `class Wrap:
    def __init__(self, x):
        self.x = x

    def a(self, v):
        return self.x.a(v)

    def b(self, v):
        return self.x.b(v)

    def c(self, v):
        return self.x.c(v)

    def d(self, v):
        return self.x.d(v)
`;

const DEEP = `class Wrap:
    def __init__(self, x):
        self.x = x
        self.cache = {}

    def a(self, v):
        if v in self.cache:
            return self.cache[v]
        out = self._load(v)
        self.cache[v] = out
        return out

    def _load(self, v):
        total = 0
        for item in self.x.items(v):
            if item.ok:
                total += item.size
            else:
                total -= 1
        return total

    def b(self, v):
        rows = []
        for item in self.x.items(v):
            if item.ok:
                rows.append(item.name)
        return sorted(rows)
`;

const MIDDLE = `class Wrap:
    def __init__(self, x):
        self.x = x
        self.cache = {}

    def a(self, v):
        if v in self.cache:
            return self.cache[v]
        out = self.x.items(v)
        self.cache[v] = out
        return out

    def b(self, v):
        return sorted(self.x.items(v))
`;

const reader = (i: number): string => `def read_${i}(path):
    try:
        with open(path) as handle:
            return handle.read()
    except OSError:
        return None
`;

const handlers = (n: number): string => Array.from({ length: n }, (_, i) => reader(i)).join("\n\n");

const PLAIN = `def read(path):
    with open(path) as handle:
        return handle.read()

${Array.from({ length: 8 }, (_, i) => `def use_${i}(path):\n    return read(path).strip() + "${i}"`).join("\n\n")}

def safe(path):
    try:
        return read(path)
    except OSError:
        return None
`;

async function run(
	kind: UnitKind,
	owner: string,
	pin: Record<string, string>,
	latest: Record<string, string>,
	renames: ReadonlyMap<string, string> = new Map(),
	path = owner === "module" ? "m.py" : "w.py",
): Promise<DesignFix> {
	const before = await side(pin);
	const after = await side(latest);
	return categoriseDesignFix({
		unit: { repository: "r", kind, path, owner },
		pin: before.tree,
		latest: after.tree,
		pinScan: before.scan,
		latestScan: after.scan,
		renames,
	});
}

const shallow = (pin: string, latest: Record<string, string>) =>
	run("shallow-module", "Wrap", { "w.py": pin }, latest);
const density = (pin: string, latest: Record<string, string>, renames?: Map<string, string>) =>
	run("exception-density", "module", { "m.py": pin }, latest, renames);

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

	test("a better movement that triage still flags is a question, not a fix", () => {
		expect(verdict("better", "exempt")[0]).toBe("fixed");
		expect(verdict("better", "flag")[0]).toBe("ambiguous");
		expect(verdict("near-better", "exempt")[0]).toBe("ambiguous");
		expect(verdict("worse", "exempt")[0]).toBe("worsened");
		expect(verdict("flat", "flag")[0]).toBe("unrelated-change");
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
