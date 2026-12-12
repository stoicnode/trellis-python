import { describe, expect, test } from "bun:test";
import type { LineKind } from "../syntax/types.ts";
import { pythonAposdFacts } from "./aposd-facts.ts";
import { parsePython } from "./parser.ts";

function facts(source: string) {
	const { tree } = parsePython("m.py", source);
	const lines: LineKind[] = source.split("\n").map(() => "code");
	return pythonAposdFacts(tree, source, lines);
}

describe("python aposd facts", () => {
	test("drops keyword and star arguments from class bases", () => {
		const [cls] = facts("class A(B, Generic[T], metaclass=M, **kw):\n    pass\n").classes;
		expect(cls?.bases).toEqual(["B", "Generic[T]"]);
	});

	test("records attributes assigned a container", () => {
		const source = [
			"class A:",
			"    _slots = {}",
			"    def __init__(self, c):",
			"        self._a = []",
			"        self._b: dict = dict()",
			"        self._c = collections.deque()",
			"        self._d = [i for i in c]",
			"        self._e = c",
			"        self._f = make()",
			"",
		].join("\n");
		expect(facts(source).classes[0]?.containerAttributes).toEqual([
			"_a",
			"_b",
			"_c",
			"_d",
			"_slots",
		]);
	});

	test("reads parameter kinds, defaults and annotations", () => {
		const [fn] = facts(
			"def f(a, b: int = 1, /, c: 'str' = 'x', *args, k, m: float = 2.0, **kw) -> dict[str, int]:\n    pass\n",
		).callables;
		expect(fn?.params.map((p) => [p.name, p.kind, p.hasDefault, p.annotation])).toEqual([
			["a", "positional", false, null],
			["b", "positional", true, "int"],
			["c", "positional", true, "'str'"],
			["args", "var-positional", false, null],
			["k", "keyword-only", false, null],
			["m", "keyword-only", true, "float"],
			["kw", "var-keyword", false, null],
		]);
		expect(fn?.returnAnnotation).toBe("dict[str, int]");
	});

	test("treats a bare star as the start of keyword-only parameters", () => {
		const [fn] = facts("def f(a, *, b):\n    pass\n").callables;
		expect(fn?.params.map((p) => p.kind)).toEqual(["positional", "keyword-only"]);
	});

	test("derives public surface, nesting and class attributes", () => {
		const result = facts(
			[
				"class Api:",
				"    limit = 3",
				"    _hidden = 1",
				"    def __init__(self):",
				"        self.name = 'x'",
				"        self._cache = {}",
				"        self.count += 1",
				"    def run(self):",
				"        def inner():",
				"            raise KeyError",
				"        raise mod.Failure('x') from None",
				"    def _private(self):",
				"        raise ValueError",
				"class _Internal:",
				"    def visible(self):",
				"        pass",
				"",
			].join("\n"),
		);
		const byName = Object.fromEntries(result.callables.map((fn) => [fn.name, fn]));
		expect(byName.run?.isPublic).toBe(true);
		expect(byName.inner?.isPublic).toBe(false);
		expect(byName._private?.isPublic).toBe(false);
		expect(byName.visible?.isPublic).toBe(false);
		expect(byName.run?.raised).toEqual(["mod.Failure"]);
		expect(byName.inner?.raised).toEqual(["KeyError"]);
		expect(byName.inner?.parentCallable).toBe(byName.run?.index ?? -1);
		expect(result.classes[0]?.attributes).toEqual(["count", "limit", "name"]);
		expect(result.classes.map((c) => [c.name, c.isPublic])).toEqual([
			["Api", true],
			["_Internal", false],
		]);
	});

	test("maps call arguments for parameters that are only passed along", () => {
		const [fn] = facts(
			"def f(a, b, c, d, e):\n    g(a, b=b)\n    g(*c)\n    g(d + 1)\n    h(e)\n    return e.x\n",
		).callables;
		const uses = Object.fromEntries((fn?.paramUses ?? []).map((u) => [u.param, u]));
		expect(uses.a?.passes).toEqual([
			{ callee: { kind: "name", name: "g" }, arg: { kind: "positional", index: 0 } },
		]);
		expect(uses.b?.passes).toEqual([
			{ callee: { kind: "name", name: "g" }, arg: { kind: "keyword", name: "b" } },
		]);
		expect(uses.c?.passes).toEqual([
			{ callee: { kind: "name", name: "g" }, arg: { kind: "star" } },
		]);
		expect(uses.d?.otherUses).toBe(1);
		expect(uses.e).toMatchObject({ otherUses: 1 });
		expect(uses.e?.passes).toHaveLength(1);
	});

	test("counts uses inside comprehensions, lambdas and nested functions as real uses", () => {
		const [fn] = facts(
			"def f(a, b, c):\n    g([a for _ in range(2)])\n    k = lambda: b\n    def inner():\n        return c\n",
		).callables;
		expect((fn?.paramUses ?? []).map((u) => [u.param, u.otherUses > 0])).toEqual([
			["a", true],
			["b", true],
			["c", true],
		]);
	});

	test("normalizes handlers so the bound name and comments do not matter", () => {
		const result = facts(
			[
				"def f():",
				"    try:",
				"        x()",
				"    except (A, B) as err:",
				"        log(err)  # note",
				"    except Exception as other:",
				"        log(other)",
				"    except:",
				"        pass",
				"",
			].join("\n"),
		);
		const [attempt] = result.tries;
		expect(attempt?.handlers.map((h) => h.exceptionType)).toEqual(["(A, B)", "Exception", null]);
		expect(attempt?.handlers[0]?.bodyKey).toBe(attempt?.handlers[1]?.bodyKey ?? "");
		expect(attempt?.handlers[0]).toMatchObject({ calls: 1, statements: 1, delegates: true });
		expect(attempt?.handlers[2]?.delegates).toBe(false);
	});

	test("marks only single-call handler bodies as delegating", () => {
		const handlerOf = (body: string) =>
			facts(`def f():\n    try:\n        x()\n    except E as e:\n${body}\n`).tries[0]?.handlers[0]
				?.delegates;
		expect(handlerOf("        raise X() from e")).toBe(false);
		expect(handlerOf("        log(e)\n        return None")).toBe(false);
		expect(handlerOf("        return handle(e)")).toBe(true);
		expect(handlerOf("        return await handle(e)")).toBe(true);
		expect(handlerOf("        handle_error(e)")).toBe(true);
		expect(handlerOf("        self._handle(e)")).toBe(true);
		expect(handlerOf("        self._conn._handle_exception(e)")).toBe(true);
		expect(handlerOf("        return self.environment.handle_exception(e)")).toBe(true);
		expect(handlerOf("        self.owner.handle(context=e)")).toBe(true);
	});

	test("does not treat logging calls or constructors as delegation", () => {
		const handlerOf = (body: string) =>
			facts(`def f():\n    try:\n        x()\n    except E as e:\n${body}\n`).tries[0]?.handlers[0]
				?.delegates;
		expect(handlerOf("        logger.warning('x', e)")).toBe(false);
		expect(handlerOf("        return Result(e)")).toBe(false);
		expect(handlerOf("        return self._log.error(e)")).toBe(false);
		expect(handlerOf("        self.pool.Result(e)")).toBe(false);
		expect(handlerOf("        other.owner.handle(e)")).toBe(false);
	});

	test("treats a logger-named receiver as logging, not delegation", () => {
		const handlerOf = (body: string) =>
			facts(`def f():\n    try:\n        x()\n    except E as e:\n${body}\n`).tries[0]?.handlers[0]
				?.delegates;
		expect(handlerOf("        self.app_logger.record(e)")).toBe(false);
		expect(handlerOf("        self._LOG.emit(e)")).toBe(false);
	});

	test("requires the bound exception to be passed for self.x.method delegation", () => {
		const handlerOf = (body: string) =>
			facts(`def f():\n    try:\n        x()\n    except E as e:\n${body}\n`).tries[0]?.handlers[0]
				?.delegates;
		expect(handlerOf("        self.conn.close()")).toBe(false);
		expect(handlerOf("        self.errors.append(other)")).toBe(false);
		expect(handlerOf("        self.errors.append(e)")).toBe(true);
	});

	test("counts handler calls in its own scope only", () => {
		const callsOf = (body: string) =>
			facts(`def f():\n    try:\n        x()\n    except E as e:\n${body}\n`).tries[0]?.handlers[0]
				?.calls;
		expect(callsOf("        a()\n        b()")).toBe(2);
		expect(callsOf("        def later():\n            a()\n            b()")).toBe(0);
		expect(callsOf("        g = lambda: a()\n        c()")).toBe(1);
	});

	test("records whether a handler raises in its own scope", () => {
		const raises = (body: string) =>
			facts(`def f():\n    try:\n        x()\n    except E as e:\n${body}\n`).tries[0]?.handlers[0]
				?.reraises;
		expect(raises("        raise X() from e")).toBe(true);
		expect(raises("        if c:\n            raise")).toBe(true);
		expect(raises("        pass")).toBe(false);
		expect(raises("        return None")).toBe(false);
		expect(raises("        def later():\n            raise X()")).toBe(false);
	});
});
