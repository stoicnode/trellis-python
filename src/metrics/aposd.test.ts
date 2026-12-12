import { describe, expect, test } from "bun:test";
import { auditWorkspace } from "../audit/index.ts";
import { compareReports } from "../compare/compare.ts";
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

describe("aposd exception density", () => {
	const guarded = (name: string, body = "log(e)\n        return None", type = "OSError") =>
		[
			`def ${name}(x):`,
			"    try:",
			"        return load(x)",
			`    except ${type} as e:`,
			`        ${body}`,
		].join("\n");

	const join = (parts: string[]) => `${parts.join("\n")}\n`;

	test("flags the same handler repeated across functions", async () => {
		const source = `${["a", "b", "c"].map((n) => guarded(n)).join("\n")}\n`;
		const all = await findings({ "e.py": source });
		expect(kind(all, "aposd.exception-density")).toEqual([]);
		expect(kind(all, "aposd.repeated-handler")[0]?.facts).toMatchObject({
			functions: 3,
			exceptionType: "OSError",
		});
	});

	test("flags a module with three silent catch-all handlers", async () => {
		const bare = [
			"def c(x):",
			"    try:",
			"        return load(x)",
			"    except:",
			"        return None",
		];
		const source = join([
			guarded("a", "pass", "Exception"),
			guarded("b", "pass", "Exception"),
			bare.join("\n"),
		]);
		const found = kind(await findings({ "e.py": source }), "aposd.exception-density");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({
			silentBroadHandlers: 3,
			minSilentBroadHandlers: 3,
			tryBlocks: 3,
		});
		expect((found[0]?.facts?.members as unknown[]).length).toBe(3);
		expect(found[0]?.range.start.line).toBe(2);
	});

	test("does not flag narrow, re-raising, acting or two silent handlers", async () => {
		const three = (body: string, type: string) =>
			join(["a", "b", "c"].map((n) => guarded(n, body, type)));
		const cases = [
			three("pass", "KeyError"),
			three("raise Missing(x) from e", "Exception"),
			three("cleanup()\n        raise", "BaseException"),
			three("log(e)", "Exception"),
			three("last = e", "Exception"),
			join([
				guarded("a", "pass", "Exception"),
				guarded("b", "pass", "Exception"),
				guarded("c", "pass", "KeyError"),
			]),
		];
		for (const source of cases)
			expect(kind(await findings({ "e.py": source }), "aposd.exception-density")).toEqual([]);
	});

	test("treats a tuple containing Exception as broad", async () => {
		const source = join(
			["a", "b", "c"].map((n) => guarded(n, "continue_ = False", "(KeyError, Exception)")),
		);
		expect(kind(await findings({ "e.py": source }), "aposd.exception-density")).toHaveLength(1);
	});

	test("does not flag handlers that delegate to a collaborator's helper", async () => {
		const source = join(["a", "b", "c"].map((n) => guarded(n, "self.conn.handle(e)")));
		expect(kind(await findings({ "e.py": source }), "aposd.repeated-handler")).toEqual([]);
	});

	test("does not flag handlers that already delegate to one helper", async () => {
		const source = `${["a", "b", "c"].map((n) => guarded(n, "handle(e)")).join("\n")}\n`;
		expect(kind(await findings({ "e.py": source }), "aposd.repeated-handler")).toEqual([]);
	});

	test("does not group the same body behind different exception types", async () => {
		const body = "raise Missing(x) from e";
		const source = `${[
			guarded("a", body, "OSError"),
			guarded("b", body, "KeyError"),
			guarded("c", body, "ValueError"),
		].join("\n")}\n`;
		expect(kind(await findings({ "e.py": source }), "aposd.repeated-handler")).toEqual([]);
	});

	test("flags the same inline re-raise for the same type in three functions", async () => {
		const source = `${["a", "b", "c"].map((n) => guarded(n, "raise Missing(x) from e")).join("\n")}\n`;
		const found = kind(await findings({ "e.py": source }), "aposd.repeated-handler");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({ functions: 3 });
	});

	test("groups tuple handlers regardless of member order and spacing", async () => {
		const body = "raise Missing(x) from e";
		const source = `${[
			guarded("a", body, "(KeyError, ValueError)"),
			guarded("b", body, "(ValueError, KeyError)"),
			guarded("c", body, "(KeyError,ValueError)"),
		].join("\n")}\n`;
		const found = kind(await findings({ "e.py": source }), "aposd.repeated-handler");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({
			functions: 3,
			exceptionType: "(KeyError, ValueError)",
		});
	});

	test("reports one finding with three members for a mixed repeated-handler group", async () => {
		const body = "raise Missing(x) from e";
		const source = `${[
			guarded("a", body, "OSError"),
			guarded("b", body, "OSError"),
			guarded("c", body, "OSError"),
			guarded("d", body, "KeyError"),
		].join("\n")}\n`;
		const found = kind(await findings({ "e.py": source }), "aposd.repeated-handler");
		expect(found).toHaveLength(1);
		expect((found[0]?.facts?.members as unknown[]).length).toBe(3);
	});

	test("does not repeat-flag different handlers or two functions", async () => {
		const source = `${guarded("a")}\n${guarded("b")}\n${guarded("c", "raise")}\n`;
		expect(kind(await findings({ "e.py": source }), "aposd.repeated-handler")).toEqual([]);
	});

	test("counts custom exception classes never caught by name", async () => {
		const source = [
			"class AppError(Exception): pass",
			"class DbError(AppError): pass",
			"def f():",
			"    try:",
			"        g()",
			"    except AppError:",
			"        pass",
			"",
		].join("\n");
		const report = await auditWorkspace(await workspace({ "x.py": source }));
		expect(report.metrics["aposd.exception-classes.production"]?.value).toBe(2);
		expect(report.metrics["aposd.exception-classes.uncaught.production"]?.value).toBe(1);
	});
});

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

describe("aposd opt-in contract", () => {
	test("is off by default: no analysis entry, metric or finding reaches the report", async () => {
		const root = await workspace(
			{ "w.py": "class W:\n    def a(self, x):\n        return self.i.a(x)\n" },
			false,
		);
		const report = await auditWorkspace(root);
		expect(report.findings.filter((f) => f.kind.startsWith("aposd."))).toEqual([]);
		expect(Object.keys(report.metrics).filter((id) => id.startsWith("aposd."))).toEqual([]);
		expect(JSON.stringify(report)).not.toContain("trellis.aposd");
	});

	test("never moves the sloppiness index", async () => {
		const files = { "w.py": "class W:\n    def a(self, x):\n        return self.i.a(x)\n" };
		const on = await auditWorkspace(await workspace(files, true));
		const off = await auditWorkspace(await workspace(files, false));
		expect(on.score.index).toBe(off.score.index);
		expect(on.findings.some((f) => f.kind === "aposd.pass-through-method")).toBe(true);
	});

	test("matches findings by owner so fixing one in a file is not a regression", async () => {
		const two = [
			"class W:",
			"    def a(self, x):",
			"        return self.i.a(x)",
			"    def b(self, x):",
			"        return self.i.b(x)",
			"",
		].join("\n");
		const one = two.replace("        return self.i.b(x)", "        return self.i.b(x) + 1");
		const baseline = await auditWorkspace(await workspace({ "w.py": two }));
		const current = await auditWorkspace(await workspace({ "w.py": one }));
		const diff = compareReports(baseline, current);
		if (diff.findings === undefined) throw new Error("comparison carried no finding deltas");
		const methods = (list: readonly Found[]) =>
			list.filter((f) => f.kind === "aposd.pass-through-method");
		expect(methods(diff.findings.resolved)).toHaveLength(1);
		expect(methods(diff.findings.new)).toHaveLength(0);
	});
});

describe("aposd partial evidence", () => {
	test("marks counts incomplete when a file has parse diagnostics", async () => {
		const report = await auditWorkspace(
			await workspace({ "ok.py": "def a():\n    return 1\n", "bad.py": "def (:\n  x = = 1\n" }),
		);
		expect(report.metrics["aposd.pass-through-methods.production"]?.state).toBe("incomplete");
	});

	test("does not map star arguments or ambiguous names onto a chain", async () => {
		const source = [
			"def top(ctx):",
			"    return mid(*ctx)",
			"def mid(ctx):",
			"    return low(ctx)",
			"def low(ctx):",
			"    return ctx.use()",
			"def low(ctx):",
			"    return ctx.other()",
			"",
		].join("\n");
		expect(kind(await findings({ "c.py": source }), "aposd.pass-through-variable")).toEqual([]);
	});
});
