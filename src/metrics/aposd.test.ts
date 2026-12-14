import { describe, expect, test } from "bun:test";
import { auditWorkspace } from "../audit/index.ts";
import { cleanupRoots, type Found, findings, kind, workspace } from "./aposd-fixtures.ts";

cleanupRoots();

describe("aposd pass-through methods", () => {
	test("flags a method that only forwards its parameters to a delegate", async () => {
		const all = await findings({
			"w.py": [
				"class Wrapper:",
				"    def __init__(self, inner):",
				"        self._inner = inner",
				"    def read(self, path, mode='r'):",
				"        return self._inner.read(path, mode)",
				"    async def fetch(self, url, *args, **kwargs):",
				"        return await self._inner.fetch(url, *args, **kwargs)",
				"    def close(self):",
				"        self._inner.close()",
				"    def named(self, a):",
				"        return self._inner.named(a)",
				"",
			].join("\n"),
		});
		const methods = kind(all, "aposd.pass-through-method");
		expect(methods.map((f) => f.facts?.name).sort()).toEqual(["close", "fetch", "named", "read"]);
		expect(methods.find((f) => f.facts?.name === "read")?.facts).toMatchObject({
			delegate: "self._inner",
			delegateKind: "self-attribute",
			addsDefaults: true,
		});
		expect(kind(all, "aposd.pass-through-class")[0]?.facts).toMatchObject({
			dominantDelegate: "self._inner",
			dominantDelegateCount: 4,
		});
	});

	const forwarders = (cls: string, targets: string[], extra = 0) =>
		[
			`class ${cls}:`,
			...targets.flatMap((t, i) => [`    def m${i}(self, x):`, `        return ${t}(x)`]),
			...Array.from(
				{ length: extra },
				(_, i) => `    def p${i}(self, x):\n        return x + ${i}`,
			),
			"",
		].join("\n");

	test("does not flag a class whose forwarders call its own methods", async () => {
		const all = await findings({
			"w.py": forwarders("V", ["self.visit_A", "self.visit_B", "self.visit_C", "self.visit_D"]),
		});
		expect(kind(all, "aposd.pass-through-class")).toEqual([]);
		expect(kind(all, "aposd.pass-through-method")).toHaveLength(4);
	});

	test("does not flag two forwarders to one delegate or three spread over delegates", async () => {
		const two = forwarders("A", ["self._a.go", "self._a.go", "self._b.go"], 1);
		const three = forwarders("B", ["self._a.go", "self._a.go", "self._b.go", "self._c.go"]);
		expect(
			kind(await findings({ "a.py": two, "b.py": three }), "aposd.pass-through-class"),
		).toEqual([]);
	});

	test("does not flag two of four forwarders to one delegate", async () => {
		const source = forwarders("A", ["self._a.go", "self._a.go"], 2);
		expect(kind(await findings({ "a.py": source }), "aposd.pass-through-class")).toEqual([]);
	});

	test("flags three forwarders to one delegate regardless of class size", async () => {
		const source = forwarders("Q", ["self._q.a", "self._q.b", "self._q.c"], 7);
		const found = kind(await findings({ "q.py": source }), "aposd.pass-through-class");
		expect(found).toHaveLength(1);
		const facts = found[0]?.facts;
		expect(facts).toMatchObject({ dominantDelegateCount: 3, publicMethods: 10 });
		expect(facts?.delegateForwarders).toHaveLength(3);
	});

	test("skips forwarders that add something or are exempt by rule", async () => {
		const all = await findings({
			"w.py": [
				"import functools",
				"class Child(Base):",
				"    def __init__(self, a):",
				"        super().__init__(a)",
				"    def drops(self, a, b):",
				"        return self._x.go(a)",
				"    def adds(self, a):",
				"        return self._x.go(a, 1)",
				"    def reorders(self, a, b):",
				"        return self._x.go(b, a)",
				"    def renamed(self, a):",
				"        return self._x.go(a + 1)",
				"    def empty(self):",
				"        return self.other()",
				"    @functools.lru_cache",
				"    def cached(self, a):",
				"        return self._x.go(a)",
				"    def logs(self, a):",
				"        print(a)",
				"        return self._x.go(a)",
				"def helper():",
				"    return run()",
				"",
			].join("\n"),
		});
		expect(kind(all, "aposd.pass-through-method")).toEqual([]);
	});

	test("flags trivial property getter and setter pairs per class", async () => {
		const lines = ["class Box:"];
		for (const name of ["a", "b", "c"])
			lines.push(
				"    @property",
				`    def ${name}(self):`,
				`        return self._${name}`,
				`    @${name}.setter`,
				`    def ${name}(self, value):`,
				`        self._${name} = value`,
			);
		const all = await findings({ "box.py": `${lines.join("\n")}\n` });
		expect(kind(all, "aposd.trivial-accessors")[0]?.facts?.properties).toEqual(["a", "b", "c"]);
	});
});

describe("aposd accessors that do real work", () => {
	test("ignores setters that validate, assign constants or write another attribute", async () => {
		const lines = ["class Box:"];
		const setters = [
			"self._a = 1",
			"self._other = value",
			"if value:\n            self._c = value",
		];
		for (const [i, name] of ["a", "b", "c"].entries())
			lines.push(
				"    @property",
				`    def ${name}(self):`,
				`        return self._${name}`,
				`    @${name}.setter`,
				`    def ${name}(self, value):`,
				`        ${setters[i]}`,
			);
		expect(
			kind(await findings({ "box.py": `${lines.join("\n")}\n` }), "aposd.trivial-accessors"),
		).toEqual([]);
	});
});

describe("aposd pass-through variables", () => {
	const chain = [
		"def top(ctx, x):",
		"    return mid(ctx, x)",
		"def mid(ctx, x):",
		"    return low(x, ctx=ctx)",
		"def low(x, ctx=None):",
		"    return ctx.use(x)",
		"",
	].join("\n");

	test("confirms a parameter handed through two functions before it is read", async () => {
		const found = kind(await findings({ "c.py": chain }), "aposd.pass-through-variable");
		expect(found.map((f) => f.facts?.parameter)).toEqual(["ctx"]);
		expect(found[0]?.facts).toMatchObject({ intermediates: 2 });
		expect((found[0]?.facts?.chain as { function: string }[]).map((h) => h.function)).toEqual([
			"top",
			"mid",
			"low",
		]);
	});

	test("never confirms a chain that ends in an unresolved call", async () => {
		const source = chain.replace("return ctx.use(x)", "return outside(ctx, x)");
		const report = await auditWorkspace(await workspace({ "c.py": source }));
		expect(kind(report.findings, "aposd.pass-through-variable")).toEqual([]);
		expect(report.metrics["aposd.pass-through-variables.unconfirmed.production"]?.value).toBe(2);
	});

	test("treats any read, branch or nested use as a real use", async () => {
		const source = chain.replace("return mid(ctx, x)", "return mid(ctx, x) if ctx else None");
		expect(kind(await findings({ "c.py": source }), "aposd.pass-through-variable")).toEqual([]);
	});
});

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

describe("aposd pass-through variable chain selection", () => {
	const names = (found: Found[]) => found.map((f) => f.facts?.parameter);

	test("does not confirm a parameter the root also hands straight to a reader", async () => {
		const source = [
			"def top(ctx, x):",
			"    probe(ctx)",
			"    return mid(ctx, x)",
			"def probe(ctx):",
			"    return ctx.ready",
			"def mid(ctx, x):",
			"    return low(x, ctx=ctx)",
			"def low(x, ctx=None):",
			"    return ctx.use(x)",
			"",
		].join("\n");
		const found = kind(await findings({ "c.py": source }), "aposd.pass-through-variable");
		expect(names(found)).not.toContain("ctx");
	});

	test("reports the shortest chain to a read", async () => {
		const source = [
			"def top(ctx):",
			"    return a(ctx)",
			"def a(ctx):",
			"    b(ctx)",
			"    return far(ctx)",
			"def b(ctx):",
			"    return ctx.v",
			"def far(ctx):",
			"    return farther(ctx)",
			"def farther(ctx):",
			"    return ctx.w",
			"",
		].join("\n");
		const found = kind(await findings({ "c.py": source }), "aposd.pass-through-variable");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({ intermediates: 2, chainSelection: "shortest" });
		expect((found[0]?.facts?.chain as { function: string }[]).map((h) => h.function)).toEqual([
			"top",
			"a",
			"b",
		]);
	});

	const layers = (n: number) => {
		const lines = ["def top(ctx):", "    ctx_ok(ctx)", "    return l1(ctx)"];
		for (let i = 1; i <= n; i += 1)
			lines.push(`def l${i}(ctx):`, i === n ? "    return ctx.v" : `    return l${i + 1}(ctx)`);
		lines.push("def ctx_ok(ctx):", "    return ctx.ok", "");
		return lines.join("\n");
	};

	test("flags a root whose deepest site is a long thread despite a 1-hop direct use", async () => {
		const found = kind(await findings({ "c.py": layers(6) }), "aposd.pass-through-variable");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({ chainSelection: "deepest-site", intermediates: 6 });
	});

	test("does not flag a root whose deepest site has only 3 layers", async () => {
		const found = kind(await findings({ "c.py": layers(3) }), "aposd.pass-through-variable");
		expect(names(found)).not.toContain("ctx");
	});

	test("still confirms when every branch only forwards", async () => {
		const source = [
			"def top(ctx, k):",
			"    return left(ctx) if k else right(ctx)",
			"def left(ctx):",
			"    return low(ctx)",
			"def right(ctx):",
			"    return low(ctx)",
			"def low(ctx):",
			"    return ctx.v",
			"",
		].join("\n");
		const found = kind(await findings({ "c.py": source }), "aposd.pass-through-variable");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({ intermediates: 2 });
	});
});
