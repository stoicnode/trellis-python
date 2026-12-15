import { describe, expect, test } from "bun:test";
import { cleanupRoots, findings, kind } from "./aposd-fixtures.ts";

cleanupRoots();

describe("aposd pass-through variables a layer converts", () => {
	const flagged = async (middle: string[], extra: string[] = []) =>
		kind(
			await findings({
				"c.py": [
					"def top(source):",
					"    return mid(source)",
					...middle,
					"def read(source):",
					"    return source.first",
					...extra,
					"",
				].join("\n"),
			}),
			"aposd.pass-through-variable",
		).map((found) => found.facts?.parameter);

	test("does not flag when a middle layer works with what it made from the parameter", async () => {
		for (const body of [
			["    value = read(source)", "    return value + 1"],
			["    (value, mask) = read(source, 0)", "    return value if mask else None"],
			["    if (value := read(source)) is None:", "        return 0", "    return value.size"],
		])
			expect(await flagged(["def mid(source):", ...body])).toEqual([]);
	});

	test("still flags a middle layer that only hands the result back or into a closure", async () => {
		for (const tail of [["    return value"], ["    return lambda item: item[value]"]])
			expect(await flagged(["def mid(source):", "    value = read(source)", ...tail])).toEqual([
				"source",
			]);
	});

	test("does not count an earlier use of the same name as a use of the result", async () => {
		const earlier = ["    for value in range(3):", "        print(value)"];
		const middle = ["def mid(source):", ...earlier, "    value = read(source)", "    return value"];
		expect(await flagged(middle)).toEqual(["source"]);
	});

	test("counts a read earlier in a loop that the result is carried round to", async () => {
		const middle = [
			"def mid(source):",
			"    value = None",
			"    for _ in range(3):",
			"        if value is not None:",
			"            print(value)",
			"        value = read(source)",
			"    return value",
		];
		expect(await flagged(middle)).toEqual([]);
	});

	test("treats a list, set or dict holding the result like a tuple that hands it back", async () => {
		for (const out of ["[value]", "{value}", '{"k": value}', "([value], 1)", "(value, [value])"])
			expect(
				await flagged(["def mid(source):", "    value = read(source)", `    return ${out}`]),
			).toEqual(["source"]);
	});

	test("still flags an unpacked or wrapped result that is only handed back", async () => {
		for (const tail of [
			["    (value, mask) = read(source)", "    return value"],
			["    [value, mask] = read(source)", "    return value, mask"],
			["    value, mask = read(source)", "    return (value, mask)"],
			["    value = read(source)", "    return (value)"],
			["    value = read(source)", "    yield value"],
		])
			expect(await flagged(["def mid(source):", ...tail])).toEqual(["source"]);
	});

	test("reads an argument list with a keyword as a use, never as an assignment", async () => {
		const used = ["    value = read(source)", "    return spare(value, flag=True)"];
		expect(await flagged(["def mid(source):", ...used])).toEqual([]);
		const unbound = ["    n = 1", "    spare(n, key=read(source))", "    return n + 1"];
		expect(await flagged(["def mid(source):", ...unbound])).toEqual(["source"]);
	});

	test("ends the chain only when every place the layer passes the parameter converts it", async () => {
		const both = ["    one = read(source)", "    two = spare(source)", "    return one + two"];
		const spare = ["def spare(source):", "    return source.second"];
		expect(await flagged(["def mid(source):", ...both], spare)).toEqual([]);
		const mixed = ["    one = read(source)", "    return spare(one, source)"];
		const second = ["def spare(one, source):", "    return one + source.second"];
		expect(await flagged(["def mid(source):", ...mixed], second)).toEqual(["source"]);
	});

	test("still confirms a chain when a layer below the root has the parameter unused", async () => {
		const middle = ["def mid(source):", "    spare(source)", "    return read(source)"];
		expect(await flagged(middle, ["def spare(source):", "    pass"])).toEqual(["source"]);
	});

	test("still flags when the call also takes another input of the layer", async () => {
		const middle = [
			"def mid(source, mode=1):",
			"    value = read(source, mode)",
			"    return -value",
		];
		expect(await flagged(middle)).toEqual(["source"]);
	});

	test("still flags when the parameter is not what the call converts", async () => {
		const middle = ["def mid(source):", "    value = read(0, source=source)", "    return -value"];
		expect(await flagged(middle)).toEqual(["source"]);
	});

	test("still flags a conversion by a method, which also depends on the object", async () => {
		const source = [
			"class Query:",
			"    def top(self, kind):",
			"        return self.mid(kind)",
			"    def mid(self, kind):",
			"        keys = self.read(kind)",
			"        return self.table.where(keys)",
			"    def read(self, kind):",
			"        return kind.keys",
			"",
		].join("\n");
		const found = kind(await findings({ "c.py": source }), "aposd.pass-through-variable");
		expect(found.map((f) => f.facts?.parameter)).toEqual(["kind"]);
	});

	test("starts a new chain below a layer that converts the value", async () => {
		const chain = ["a", "b", "c", "d"];
		const source = [
			"def top(source):",
			"    return mid(source)",
			"def mid(source):",
			"    value = a(source)",
			"    return value + 1",
			...chain.flatMap((name, at) => [
				`def ${name}(source):`,
				at === chain.length - 1 ? "    return source.v" : `    return ${chain[at + 1]}(source)`,
			]),
			"",
		].join("\n");
		const found = kind(await findings({ "c.py": source }), "aposd.pass-through-variable");
		expect(found).toHaveLength(1);
		expect((found[0]?.facts?.chain as { function: string }[]).map((h) => h.function)).toEqual([
			"a",
			"b",
			"c",
			"d",
		]);
	});

	test("starts the lower chain whichever order converting layers are defined in", async () => {
		const x = ["def x(source):", "    v = a(source)", "    return v + 1"];
		const y = ["def y(source):", "    v = x(source)", "    return v + 1"];
		const rest = [
			"def a(source):",
			"    return b(source)",
			"def b(source):",
			"    return c(source)",
			"def c(source):",
			"    return d(source)",
			"def d(source):",
			"    return source.v",
		];
		for (const order of [
			[...x, ...y],
			[...y, ...x],
		]) {
			const source = [...order, ...rest, ""].join("\n");
			const found = kind(await findings({ "c.py": source }), "aposd.pass-through-variable");
			expect(found.map((f) => f.facts?.chain)).toHaveLength(1);
		}
	});

	test("does not count a read in the statement that rebinds the name", async () => {
		const middle = [
			"def mid(source):",
			"    value = 0",
			"    value = blend(source, value)",
			"    return value",
		];
		expect(
			await flagged(middle, ["def blend(source, prior):", "    return source.first + prior"]),
		).toEqual(["source"]);
	});

	test("still flags a root that converts before the parameter goes further down", async () => {
		const source = [
			"def top(source):",
			"    value = mid(source)",
			"    return value + 1",
			"def mid(source):",
			"    return read(source)",
			"def read(source):",
			"    return source.first",
			"",
		].join("\n");
		const found = kind(await findings({ "c.py": source }), "aposd.pass-through-variable");
		expect(found.map((f) => f.facts?.parameter)).toEqual(["source"]);
	});
});
