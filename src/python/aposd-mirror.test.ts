import { describe, expect, test } from "bun:test";
import type { LineKind } from "../syntax/types.ts";
import { pythonAposdFacts } from "./aposd-facts.ts";
import { parsePython } from "./parser.ts";

function facts(source: string) {
	const { tree } = parsePython("m.py", source);
	const lines: LineKind[] = source.split("\n").map(() => "code");
	return pythonAposdFacts(tree, source, lines);
}

describe("python aposd mirrors", () => {
	const mirrorOf = (method: string[], name = "go") => {
		const source = ["class A:", "    def __init__(self, c):", "        self.c = c", ...method, ""];
		return facts(source.join("\n")).callables.find((fn) => fn.name === name)?.mirror ?? null;
	};

	test("accepts a call that wraps arguments in builtins, awaits or binds the result", () => {
		const plain = { target: "self-attribute", attribute: "c", name: "go" } as const;
		expect(mirrorOf(["    def go(self, k):", "        return self.c.go(str(k), len(k))"])).toEqual(
			plain,
		);
		expect(mirrorOf(["    async def go(self, k):", "        return await self.c.go(k)"])).toEqual(
			plain,
		);
		expect(
			mirrorOf(["    def go(self, k):", "        r = self.c.go(k)", "        return r"]),
		).toEqual(plain);
		expect(
			mirrorOf([
				"    def go(self, k, o=None):",
				"        o = o or {}",
				"        return self.c.go(k, o)",
			]),
		).toEqual(plain);
		expect(
			mirrorOf([
				"    def go(self, k, o=None):",
				"        if o is None:",
				"            o = {}",
				"        return self.c.go(k, o)",
			]),
		).toEqual(plain);
	});

	test("rejects other calls, nested builtin calls and non-plain arguments", () => {
		const body = (arg: string) => ["    def go(self, k):", `        return self.c.go(${arg})`];
		expect(mirrorOf(body("convert(k)"))).toBeNull();
		expect(mirrorOf(body("str(len(k))"))).toBeNull();
		expect(mirrorOf(body("k + 1"))).toBeNull();
		expect(mirrorOf(body("str(k, 1)"))).toBeNull();
	});

	test("rejects a body that does anything besides defaulting and the call", () => {
		const around = (extra: string[]) => [
			"    def go(self, k, o=None):",
			...extra,
			"        return self.c.go(k, o)",
		];
		expect(mirrorOf(around(["        audit(k)"]))).toBeNull();
		expect(mirrorOf(around(["        self.hits = 1"]))).toBeNull();
		expect(mirrorOf(around(["        raise ValueError(k)"]))).toBeNull();
		expect(mirrorOf(around(["        with lock:", "            pass"]))).toBeNull();
		expect(mirrorOf(around(["        for _ in k:", "            pass"]))).toBeNull();
		expect(mirrorOf(around(["        x = 1"]))).toBeNull();
		expect(
			mirrorOf(
				around([
					"        if o is None:",
					"            o = 1",
					"        else:",
					"            o = 2",
				]),
			),
		).toBeNull();
		expect(mirrorOf(around(["        if o is None:", "            audit(o)"]))).toBeNull();
	});

	test("rejects a call nested in a branch, a doubled call and a stray return", () => {
		expect(
			mirrorOf(["    def go(self, k):", "        if k:", "            return self.c.go(k)"]),
		).toBeNull();
		expect(
			mirrorOf(["    def go(self, k):", "        self.c.go(k)", "        return self.c.go(k)"]),
		).toBeNull();
		expect(
			mirrorOf(["    def go(self, k):", "        r = self.c.go(k)", "        return r + 1"]),
		).toBeNull();
		expect(mirrorOf(["    def go(self, k):", "        r = self.c.go(k)"])).toBeNull();
	});

	test("lets a super mirror be the call alone", () => {
		const sup = (extra: string[]) => [
			"    def go(self, k=None):",
			...extra,
			"        return super().go(k)",
		];
		expect(mirrorOf(sup([]))).toEqual({ target: "super", attribute: null, name: "go" });
		expect(mirrorOf(sup(["        k = k or 1"]))).toBeNull();
	});
});
