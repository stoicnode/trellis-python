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

async function flagged(source: string, injection: Pick<Injection, "kind" | "line">) {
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
		expect(injected.source.match(/except OSError as exc:/g)).toHaveLength(3);
		expect(await flagged(injected.source, injected)).toBe(true);
		expect(await flagged(LEDGER, injected)).toBe(false);
	});

	test("is deterministic and refuses unparsable input", () => {
		expect(injectRepeatedHandler(LEDGER, "x")).toEqual(injectRepeatedHandler(LEDGER, "x"));
		expect(injectRepeatedHandler("def f(:\n", "x")).toBeNull();
	});
});
