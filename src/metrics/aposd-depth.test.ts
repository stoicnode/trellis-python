import { describe, expect, test } from "bun:test";
import { cleanupRoots, findings, kind } from "./aposd-fixtures.ts";

cleanupRoots();

describe("aposd shallow modules", () => {
	function methods(count: number, params: number, body: number): string[] {
		const args = Array.from({ length: params }, (_, i) => `a${i}`).join(", ");
		const lines = Array.from({ length: body - 1 }, (_, i) => `        x${i} = ${i}`);
		return Array.from({ length: count }, (_, n) => [
			`    def m${n}(self, ${args}):`,
			...lines,
			"        return a0",
		]).flat();
	}
	const klass = (header: string, count = 4, params = 2, body = 1) =>
		`${[header, ...methods(count, params, body)].join("\n")}\n`;
	const shallow = async (files: Record<string, string>) =>
		kind(await findings(files), "aposd.shallow-module");

	test("flags a standalone class of one-line public methods", async () => {
		const found = await shallow({ "t.py": klass("class Thin:") });
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({
			unitKind: "class",
			publicCallables: 4,
			requiredParams: 8,
			behaviorMethods: 4,
		});
		expect(found[0]?.facts?.ratio as number).toBeLessThanOrEqual(1.25);
	});

	test("does not flag a deep class", async () => {
		expect(await shallow({ "t.py": klass("class Deep:", 4, 2, 10) })).toEqual([]);
	});

	test("does not flag subclasses, subclassed classes, dunder-only classes or modules", async () => {
		expect(await shallow({ "t.py": klass("class Thin(Base):") })).toEqual([]);
		expect(
			await shallow({
				"t.py": klass("class Thin:"),
				"c.py": "class Child(Thin):\n    pass\n",
			}),
		).toEqual([]);
		const dunders = [
			"class Value:",
			`    def __init__(self, ${Array.from({ length: 8 }, (_, i) => `a${i}`).join(", ")}):`,
			"        self.a0 = a0",
			"    def __eq__(self, other):",
			"        return self.a0 == other.a0",
			"    def __repr__(self):",
			"        return 'Value'",
			"    @property",
			"    def first(self):",
			"        return self.a0",
			"    @property",
			"    def second(self):",
			"        return self.a0",
			"",
		].join("\n");
		expect(await shallow({ "t.py": dunders })).toEqual([]);
		const functions = Array.from({ length: 6 }, (_, i) => `def f${i}(a, b):\n    return a\n`).join(
			"",
		);
		expect(await shallow({ "t.py": functions })).toEqual([]);
	});

	test("ignores metaclass keyword arguments when judging bases", async () => {
		expect(await shallow({ "t.py": klass("class Thin(metaclass=Meta):") })).toEqual([]);
		expect(
			await shallow({
				"t.py": klass("class Thin:"),
				"c.py": "class Child(Base, metaclass=Meta):\n    pass\n",
			}),
		).toHaveLength(1);
	});

	test("does not count a cached_property as a behaviour method", async () => {
		const source = `${klass("class Thin:", 2)}    @cached_property\n    def lazy(self, a0, a1):\n        return a0\n`;
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("needs three behaviour methods, so exactly two do not qualify", async () => {
		expect(await shallow({ "t.py": klass("class Thin:", 2, 4) })).toEqual([]);
		expect(await shallow({ "t.py": klass("class Thin:", 3, 3) })).toHaveLength(1);
	});

	test("does not flag a ratio just above the cut", async () => {
		// interface cost 9; body 12 lines gives ratio 1.33 > 1.25, 9 lines gives 1.0
		expect(await shallow({ "t.py": klass("class Edge:", 3, 2, 3) })).toEqual([]);
		expect(await shallow({ "t.py": klass("class Edge:", 3, 2, 2) })).toHaveLength(1);
	});

	test("treats object and Generic bases as standalone", async () => {
		const files = {
			"o.py": klass("class ThinObject(object):"),
			"g.py": `from typing import Generic, TypeVar\nT = TypeVar("T")\n${klass("class ThinGeneric(Generic[T]):")}`,
		};
		expect((await shallow(files)).map((f) => f.path).sort()).toEqual(["g.py", "o.py"]);
	});
});
