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
