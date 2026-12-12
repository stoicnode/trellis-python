import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePython } from "../python/parser.ts";
import { aposdFindingsIn, flagsInjection } from "./injection-detect.ts";
import {
	type Injection,
	injectPassThroughClass,
	injectPassThroughMethod,
	injectPassThroughVariable,
	injectRepeatedHandler,
} from "./violation-injectors.ts";

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function flagged(source: string, injection: Pick<Injection, "kind" | "line" | "endLine">) {
	const root = await mkdtemp(join(tmpdir(), "trellis-inject-"));
	roots.push(root);
	await writeFile(join(root, "mod.py"), source);
	return flagsInjection(await aposdFindingsIn(root), "mod.py", injection);
}

const parses = (source: string) => parsePython("mod.py", source).diagnostics.length === 0;

const LEDGER = `class Ledger:
    def __init__(self):
        self.rows = []

    def record(self, name, amount=0, *, tag=None, **extra):
        entry = {"name": name, "amount": amount, "tag": tag}
        entry.update(extra)
        self.rows.append(entry)
        return len(self.rows)

    def total(self, minimum):
        return sum(r["amount"] for r in self.rows if r["amount"] >= minimum)

    def names(self, prefix):
        found = [r["name"] for r in self.rows]
        return [n for n in found if n.startswith(prefix)]

    def clear(self, keep):
        self.rows = self.rows[:keep]
        return len(self.rows)


if __name__ == "__main__":
    print(Ledger().total(0))
`;

describe("injectPassThroughMethod", () => {
	test("renames a method and leaves a flagged forwarder with the same signature", async () => {
		const injected = injectPassThroughMethod(LEDGER, "s1");
		expect(injected?.kind).toBe("aposd.pass-through-method");
		if (injected === null) throw new Error("expected an injection");
		expect(parses(injected.source)).toBe(true);
		expect(injected.source).toMatch(/def _\w+_impl\(self/);
		expect(await flagged(injected.source, injected)).toBe(true);
		expect(await flagged(LEDGER, injected)).toBe(false);
	});

	test("keeps defaults, keyword-only and variadic parameters in the forwarder", () => {
		for (const seed of ["a", "b", "c", "d", "e", "f"]) {
			const out = injectPassThroughMethod(LEDGER, seed);
			if (out?.source.includes("def record(")) {
				expect(out.source).toContain("def record(self, name, amount=0, *, tag=None, **extra):");
				expect(out.source).toContain("return self._record_impl(name, amount, tag=tag, **extra)");
				return;
			}
		}
		throw new Error("no seed picked record");
	});

	test("reports the line of the forwarder in the returned source", () => {
		const out = injectPassThroughMethod(LEDGER, "s1");
		const line = out?.source.split("\n")[(out?.line ?? 1) - 1] ?? "";
		expect(line).toMatch(/^\s+def \w+\(self/);
		expect(line).not.toContain("_impl");
	});

	test("is deterministic per seed", () => {
		expect(injectPassThroughMethod(LEDGER, "x")).toEqual(injectPassThroughMethod(LEDGER, "x"));
	});

	test("returns null without a suitable method", () => {
		expect(injectPassThroughMethod("def f(a):\n    return a\n", "s")).toBeNull();
		expect(injectPassThroughMethod("class A:\n    def f(self:\n", "s")).toBeNull();
	});

	test("skips decorated, private and async methods", () => {
		const source = `class A:
    @staticmethod
    def f(a, b):
        x = a + b
        y = x * 2
        return y

    def _g(self, a):
        x = a + 1
        y = x * 2
        return y

    async def h(self, a):
        x = a + 1
        y = x * 2
        return y
`;
		expect(injectPassThroughMethod(source, "s")).toBeNull();
	});
});

describe("injectPassThroughClass", () => {
	test("appends a facade class that the detector flags", async () => {
		const injected = injectPassThroughClass(LEDGER, "s1");
		expect(injected?.kind).toBe("aposd.pass-through-class");
		if (injected === null) throw new Error("expected an injection");
		expect(parses(injected.source)).toBe(true);
		expect(injected.source).toContain("class LedgerFacade:");
		expect(injected.source.indexOf("class LedgerFacade")).toBeLessThan(
			injected.source.indexOf("__main__"),
		);
		expect(await flagged(injected.source, injected)).toBe(true);
		expect(await flagged(LEDGER, injected)).toBe(false);
	});

	test("is deterministic per seed and null for small classes", () => {
		expect(injectPassThroughClass(LEDGER, "x")).toEqual(injectPassThroughClass(LEDGER, "x"));
		expect(
			injectPassThroughClass("class A:\n    def f(self, a):\n        return a\n", "x"),
		).toBeNull();
	});
});

describe("injectPassThroughVariable", () => {
	test("appends a ctx chain that the detector flags", async () => {
		const injected = injectPassThroughVariable(LEDGER, "s");
		expect(injected?.kind).toBe("aposd.pass-through-variable");
		if (injected === null) throw new Error("expected an injection");
		expect(parses(injected.source)).toBe(true);
		expect(await flagged(injected.source, injected)).toBe(true);
		expect(await flagged(LEDGER, injected)).toBe(false);
	});

	test("is deterministic and refuses a name collision", () => {
		expect(injectPassThroughVariable(LEDGER, "x")).toEqual(injectPassThroughVariable(LEDGER, "x"));
		const first = injectPassThroughVariable(LEDGER, "x");
		expect(injectPassThroughVariable(first?.source ?? "", "x")).toBeNull();
	});
});

describe("injectRepeatedHandler", () => {
	test("appends three identical OSError handlers that the detector flags", async () => {
		const injected = injectRepeatedHandler(LEDGER, "s");
		expect(injected?.kind).toBe("aposd.repeated-handler");
		if (injected === null) throw new Error("expected an injection");
		expect(parses(injected.source)).toBe(true);
		expect(injected.source.match(/except OSError as exc:/g)?.length).toBeGreaterThanOrEqual(3);
		expect(await flagged(injected.source, injected)).toBe(true);
		expect(await flagged(LEDGER, injected)).toBe(false);
	});

	test("is deterministic and refuses unparsable input", () => {
		expect(injectRepeatedHandler(LEDGER, "x")).toEqual(injectRepeatedHandler(LEDGER, "x"));
		expect(injectRepeatedHandler("def f(:\n", "x")).toBeNull();
	});
});

describe("shape variation", () => {
	const seeds = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];

	test("varies chain length, handler count, handler body and facade shape per seed", async () => {
		const chains = new Set(
			seeds.map(
				(x) => injectPassThroughVariable(LEDGER, x)?.source.match(/def _inject_p\d/g)?.length,
			),
		);
		const handlers = new Set(
			seeds.map((x) => injectRepeatedHandler(LEDGER, x)?.source.match(/except OSError/g)?.length),
		);
		const bodies = new Set(
			seeds.map((x) => injectRepeatedHandler(LEDGER, x)?.source.includes("log(exc)")),
		);
		const stores = new Set(
			seeds.map(
				(x) => injectPassThroughClass(LEDGER, x)?.source.match(/self\.(_?inner) = inner/)?.[1],
			),
		);
		expect([...chains].sort()).toEqual([2, 3, 4]);
		expect([...handlers].sort()).toEqual([3, 4, 5]);
		expect(bodies.size).toBe(2);
		expect([...stores].sort()).toEqual(["_inner", "inner"]);
		for (const x of seeds)
			for (const inj of [
				injectPassThroughVariable(LEDGER, x),
				injectRepeatedHandler(LEDGER, x),
				injectPassThroughClass(LEDGER, x),
			])
				if (inj !== null) expect(await flagged(inj.source, inj)).toBe(true);
	});

	test("reports the end line of the injected unit", () => {
		const out = injectRepeatedHandler(LEDGER, "s");
		const lines = out?.source.split("\n") ?? [];
		expect(lines[(out?.endLine ?? 0) - 1]?.trim()).not.toBe("");
		expect(lines[out?.endLine ?? 0]?.trim()).toBe("");
	});
});

describe("appendPoint", () => {
	test("ignores guard-looking text inside a docstring", () => {
		const source = `"""Usage:

if __name__ == "__main__":
    run()
"""


def run(a):
    return a
`;
		const out = injectRepeatedHandler(source, "s");
		expect(out).not.toBeNull();
		expect(out?.source.indexOf("def _inject_read_a")).toBeGreaterThan(source.indexOf("def run"));
		expect(out?.source.indexOf("def _inject_read_a")).toBeGreaterThan(
			out?.source.indexOf("run()") ?? 0,
		);
	});
});

describe("flagsInjection", () => {
	test("does not count a pre-existing cluster outside the injected lines", async () => {
		const cluster = ["a", "b", "c"]
			.map(
				(n) =>
					`def old_${n}(path):\n    try:\n        return open(path).read()\n    except OSError as exc:\n        detail = str(exc)\n        return detail\n`,
			)
			.join("\n\n");
		const source = `def head():\n    return 1\n\n\n${cluster}`;
		expect(await flagged(source, { kind: "aposd.repeated-handler", line: 1, endLine: 3 })).toBe(
			false,
		);
		expect(await flagged(source, { kind: "aposd.repeated-handler", line: 5, endLine: 30 })).toBe(
			true,
		);
	});

	test("requires the matched finding to be new when findings before are given", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-inject-"));
		roots.push(root);
		const injected = injectPassThroughClass(LEDGER, "s1");
		if (injected === null) throw new Error("expected an injection");
		await writeFile(join(root, "mod.py"), injected.source);
		const findings = await aposdFindingsIn(root);
		expect(flagsInjection(findings, "mod.py", injected, [])).toBe(true);
		expect(flagsInjection(findings, "mod.py", injected, findings)).toBe(false);
	});
});

const DOC_SKIPS: Array<[string, string]> = [
	[
		"non-literal defaults",
		"    def go(self, a, b=make()):\n        x = a + b\n        y = x * 2\n        return y\n",
	],
	[
		"recursive self calls",
		"    def go(self, a):\n        x = self.go(a - 1) if a else 0\n        y = x * 2\n        return y\n",
	],
	[
		"stack-sensitive bodies",
		"    def go(self, a):\n        x = _getframe(1)\n        y = a + 1\n        return (x, y)\n",
	],
	[
		"documented methods",
		'    def go(self, a):\n        """Docs."""\n        x = a + 1\n        y = x * 2\n        return y\n',
	],
	[
		"bare references in the class body",
		"    handler = go\n\n    def go(self, a):\n        x = a + 1\n        y = x * 2\n        return y\n",
	],
];

describe("pass-through-method skip rules", () => {
	for (const [name, method] of DOC_SKIPS)
		test(`skips ${name}`, () => {
			const source = `def make():\n    return 1\n\n\nclass A:\n${method}`;
			expect(injectPassThroughMethod(source, "s")).toBeNull();
		});

	const GOOD = "    def go(self, a):\n        x = a + 1\n        y = x * 2\n        return y\n";

	test("is eligible without any hazard", () => {
		expect(injectPassThroughMethod(`class A:\n${GOOD}`, "s")).not.toBeNull();
	});

	test("skips abstract-like bases and metaclasses", () => {
		for (const head of ["class A(ABC):", "class A(Protocol):", "class A(metaclass=Meta):"])
			expect(injectPassThroughMethod(`${head}\n${GOOD}`, "s")).toBeNull();
	});

	test("skips methods used through other objects but not through self or super", () => {
		expect(
			injectPassThroughMethod(`class A:\n${GOOD}\n\ndef use(o):\n    return o.go(1)\n`, "s"),
		).toBeNull();
		expect(
			injectPassThroughMethod(
				`class A:\n${GOOD}\n    def other(self):\n        return self.go(1)\n`,
				"s",
			),
		).not.toBeNull();
	});
});
