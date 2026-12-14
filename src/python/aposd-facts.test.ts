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

	test("marks a pass as converting when the body works with what the call returns", () => {
		const [fn] = facts("def f(a, b):\n    x = g(a)\n    h(b)\n    return x.size\n").callables;
		const uses = Object.fromEntries((fn?.paramUses ?? []).map((u) => [u.param, u]));
		expect(uses.a?.passes.map((site) => site.converts)).toEqual([true]);
		expect(uses.b?.passes.map((site) => site.converts)).toEqual([false]);
	});

	test("maps call arguments for parameters that are only passed along", () => {
		const [fn] = facts(
			"def f(a, b, c, d, e):\n    g(a, b=b)\n    g(*c)\n    g(d + 1)\n    h(e)\n    return e.x\n",
		).callables;
		const uses = Object.fromEntries((fn?.paramUses ?? []).map((u) => [u.param, u]));
		expect(uses.a?.passes).toEqual([
			{
				callee: { kind: "name", name: "g" },
				arg: { kind: "positional", index: 0 },
				converts: false,
			},
		]);
		expect(uses.b?.passes).toEqual([
			{ callee: { kind: "name", name: "g" }, arg: { kind: "keyword", name: "b" }, converts: false },
		]);
		expect(uses.c?.passes).toEqual([
			{ callee: { kind: "name", name: "g" }, arg: { kind: "star" }, converts: false },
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

	test("derives logging, outcome and translation facts of a handler", () => {
		const handler = (body: string) =>
			facts(`def f():\n    try:\n        x()\n    except E as e:\n${body}\n`).tries[0]?.handlers[0];
		const logged = handler("        log.warning('a')\n        pass\n        value = 1");
		expect(logged).toMatchObject({ logStatements: 1, nonLogCalls: 0, outcomeKey: "value = 1" });
		expect(handler("        cleanup()")?.nonLogCalls).toBe(1);
		expect(handler("        log.error(e)")?.usesBound).toBe(true);
		expect(handler("        value = 'a'")?.maskedKey).toBe(
			handler("        value = 'b'")?.maskedKey,
		);
		expect(handler("        raise Other(e) from e")?.raisedName).toBe("Other");
		expect(handler("        log.exception('x')\n        raise")?.bareReraise).toBe(true);
		expect(handler("        raise")?.bareReraise).toBe(false);
	});

	test("marks whole-function try statements and suppress blocks", () => {
		const source = [
			"def a():",
			'    """Doc."""',
			"    try:",
			"        x()",
			"    except Exception:",
			"        return None",
			"def b():",
			"    y()",
			"    try:",
			"        x()",
			"    except Exception:",
			"        pass",
			"def c():",
			"    with contextlib.suppress(OSError, KeyError):",
			"        x()",
			"",
		].join("\n");
		const result = facts(source);
		expect(result.tries.map((t) => t.wholeFunction)).toEqual([true, false]);
		expect(result.suppresses).toMatchObject([
			{ types: ["OSError", "KeyError"], wholeFunction: true },
		]);
	});

	test("reads mirrors, proxy and plain accessors, refs, decisions and attribute origins", () => {
		const source = [
			"@dataclass",
			"class A(B):",
			"    def __init__(self, c, d):",
			"        self.c = c",
			"        self.e = make(d)",
			"        self.f = 1",
			"    def go(self, k):",
			"        return self.c.go(k)",
			"    def stop(self, k):",
			"        self.c.stop(k)",
			"    def skip(self, k):",
			"        return super().other(k)",
			"    @property",
			"    def size(self):",
			"        return self.c.size",
			"    def get_f(self):",
			"        return self.f",
			"    def set_f(self, v):",
			"        self.f = v",
			"    def pick(self, x):",
			"        if x and helper(x):",
			"            return [i for i in x if i]",
			"",
		].join("\n");
		const { callables, classes } = facts(source);
		const by = (name: string) => callables.find((fn) => fn.name === name);
		expect(by("go")?.mirror).toEqual({ target: "self-attribute", attribute: "c", name: "go" });
		expect(by("stop")?.mirror?.name).toBe("stop");
		expect(by("skip")?.mirror).toBeNull();
		expect(by("size")?.accessor).toMatchObject({ kind: "proxy", held: "c", viaProperty: true });
		expect(by("get_f")?.accessor).toMatchObject({ kind: "getter", viaProperty: false });
		expect(by("set_f")?.accessor).toMatchObject({ kind: "setter", viaProperty: false });
		expect(by("__init__")?.accessor).toBeNull();
		expect(by("pick")?.decisions).toBe(3);
		expect(by("pick")?.refs).toEqual(["helper", "i", "x"]);
		expect(classes[0]?.decorators).toEqual(["dataclass"]);
		expect(classes[0]?.attributeOrigins).toEqual([
			{ attribute: "c", kind: "param", callee: null },
			{ attribute: "e", kind: "call", callee: "make" },
			{ attribute: "f", kind: "other", callee: null },
		]);
	});

	test("reads the named and self-method callees of a body", () => {
		const source = [
			"class A:",
			"    def go(self, k, hook):",
			"        helper(k)",
			"        self.step(k)",
			"        hook(k)",
			"        other.run(k)",
			"        helper(k)",
			"        return [make(i) for i in k]",
			"",
		].join("\n");
		const go = facts(source).callables.find((fn) => fn.name === "go");
		expect(go?.calls).toEqual([
			{ kind: "name", name: "helper" },
			{ kind: "name", name: "hook" },
			{ kind: "name", name: "make" },
			{ kind: "self-method", name: "step" },
		]);
		expect(go?.locals).toContain("hook");
	});

	test("reads a logger as a word of the receiver", () => {
		const handler = (receiver: string) =>
			facts(
				[
					"def f():",
					"    try:",
					"        g()",
					"    except OSError:",
					`        ${receiver}.error('x')`,
					"        raise",
					"",
				].join("\n"),
			).tries[0]?.handlers[0];
		expect(handler("self._logger")).toMatchObject({ logStatements: 1, bareReraise: true });
		expect(handler("LOG")).toMatchObject({ logStatements: 1 });
		expect(handler("catalog")).toMatchObject({ logStatements: 0, bareReraise: false });
	});

	test("records held-call receivers and raise sites outside handlers", () => {
		const source = [
			"class A(B):",
			"    def go(self, x, y):",
			"        self.helper(x)",
			"        self._c.send(x).done()",
			"        super().go(x)",
			"        os.path.join(x)",
			"        y.close()",
			"        make(x)",
			"        make(x).other()",
			"        self._items[x].put(y)",
			"        c = self._client",
			"        c.get(x)",
			"        ValueError(x)",
			"    def check(self, x):",
			"        if x:",
			"            raise ValueError(x)",
			"        try:",
			"            run(x)",
			"        except KeyError:",
			"            raise",
			"        else:",
			"            raise IndexError",
			"        def inner():",
			"            raise OSError",
			"",
		].join("\n");
		const by = (name: string) => facts(source).callables.find((fn) => fn.name === name);
		expect(by("go")?.heldCalls).toEqual([
			{ kind: "self-attribute", attribute: "_c" },
			{ kind: "self-attribute", attribute: "_client" },
			{ kind: "self-attribute", attribute: "_items" },
			{ kind: "super" },
		]);
		expect(by("check")?.raiseSites).toBe(2);
		expect(by("inner")?.raiseSites).toBe(1);
	});
});
