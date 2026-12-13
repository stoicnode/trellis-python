import { describe, expect, test } from "bun:test";
import { cleanupRoots, findings, kind } from "./aposd-fixtures.ts";

cleanupRoots();

const join = (lines: string[]): string => `${lines.join("\n")}\n`;

/** Methods that forward their parameters to `self.<target>.<same name>`. */
const forwards = (names: string[], target = "_inner"): string[] =>
	names.flatMap((n) => [`    def ${n}(self, key):`, `        return self.${target}.${n}(key)`]);

describe("aposd shallow modules", () => {
	/** The flagged classes only: classes triage routes to a model are covered in aposd-triage.test.ts. */
	const shallow = async (files: Record<string, string>) =>
		kind(await findings(files), "aposd.shallow-module").filter((f) => f.facts?.triage === "flag");

	test("flags a class whose methods forward to a held object, advisory only", async () => {
		const source = join([
			"class Gateway:",
			"    def __init__(self, inner):",
			"        self._inner = inner",
			...forwards(["get", "put", "drop"]),
		]);
		const found = await shallow({ "t.py": source });
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({
			confidence: "advisory",
			rules: ["S1"],
			publicMethods: 3,
			passThroughMethods: 3,
		});
		const witnesses = found[0]?.facts?.witnesses as { rule: string; members: unknown[] }[];
		expect(witnesses[0]?.members).toHaveLength(3);
	});

	test("counts mirrors that default arguments around one same-named call", async () => {
		const method = (n: string, defaulting: string[]) => [
			`    def ${n}(self, key, opt=None):`,
			...defaulting,
			`        return self._inner.${n}(key, opt)`,
		];
		const make = (defaulting: string[]) =>
			join([
				"class Mirror:",
				"    def __init__(self, inner):",
				"        self._inner = inner",
				...["a", "b", "c", "d"].flatMap((n) => method(n, defaulting)),
			]);
		const found = await shallow({ "t.py": make(["        opt = opt or {}"]) });
		expect(found[0]?.facts).toMatchObject({ confidence: "advisory", passThroughMethods: 4 });
		// Branching defaults hide decisions, which mirrors no longer subtract from the rest.
		const branching = make(["        if opt is None:", "            opt = {}"]);
		expect(await shallow({ "u.py": branching })).toEqual([]);
	});

	test("does not count a mirror that loops or does other work with the result", async () => {
		const method = (n: string) => [
			`    def ${n}(self, key):`,
			`        value = self._inner.${n}(key)`,
			"        return value + 1",
		];
		const source = join([
			"class Doing:",
			"    def __init__(self, inner):",
			"        self._inner = inner",
			...["a", "b", "c"].flatMap(method),
		]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("does not flag a facade over its own private engine", async () => {
		const source = join([
			"class _Engine:",
			"    def get(self, key):",
			"        return key",
			"class Facade:",
			"    def __init__(self):",
			"        self._engine = _Engine()",
			...forwards(["get", "put", "drop"], "_engine"),
		]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("reads paired accessors as pass-through only across three attributes", async () => {
		const pair = (n: string) => [
			`    def get_${n}(self):`,
			`        return self._${n}`,
			`    def set_${n}(self, value):`,
			`        self._${n} = value`,
		];
		const three = join(["class Bag:", ...["a", "b", "c"].flatMap(pair)]);
		expect((await shallow({ "t.py": three }))[0]?.facts).toMatchObject({
			passThroughMethods: 6,
			publicMethods: 6,
		});
		const two = join(["class Bag:", ...["a", "b"].flatMap(pair)]);
		expect(await shallow({ "t.py": two })).toEqual([]);
	});

	test("counts a property getter and setter as one interface method", async () => {
		const prop = (n: string) => [
			"    @property",
			`    def ${n}(self):`,
			`        return self._${n}`,
			`    @${n}.setter`,
			`    def ${n}(self, value):`,
			`        self._${n} = value`,
		];
		const source = join(["class Bag:", ...["a", "b", "c"].flatMap(prop)]);
		expect((await shallow({ "t.py": source }))[0]?.facts).toMatchObject({
			publicMethods: 3,
			passThroughMethods: 3,
		});
	});

	test("reads proxy accessors as pass-through", async () => {
		const proxy = (n: string) => [
			"    @property",
			`    def ${n}(self):`,
			`        return self._order.${n}`,
		];
		const source = join([
			"class View:",
			"    def __init__(self, order):",
			"        self._order = order",
			...["total", "owner", "status"].flatMap(proxy),
		]);
		expect((await shallow({ "t.py": source }))[0]?.facts).toMatchObject({ passThroughMethods: 3 });
	});

	test("does not count an unpaired read-only getter", async () => {
		const source = join([
			"class Lone:",
			"    def get_a(self):",
			"        return self._a",
			"    def get_b(self):",
			"        return self._b",
			"    def get_c(self):",
			"        return self._c",
		]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("no longer flags many trivial methods that merely hide no decisions", async () => {
		const method = (n: string) => [
			`    def ${n}(self, x):`,
			"        self.last = x * 2",
			"        return x",
		];
		const source = join(["class Steps:", ...["a", "b", "c", "d", "e", "f"].flatMap(method)]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("does not flag a class whose methods hide decisions", async () => {
		const method = (n: string) => [
			`    def ${n}(self, x):`,
			"        if x:",
			"            return 1",
			"        return 2",
		];
		const source = join(["class Deep:", ...["a", "b", "c", "d", "e", "f"].flatMap(method)]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("counts decisions behind private module helpers toward depth", async () => {
		const method = (n: string) => [`    def ${n}(self, x):`, "        return _work(x)"];
		const source = join([
			"def _work(x):",
			"    for _ in range(3):",
			"        if x:",
			"            x -= 1",
			"        elif x < 0:",
			"            x += 1",
			"    return x",
			"class Hider:",
			...["a", "b", "c", "d", "e", "f"].flatMap(method),
		]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("never judges records, interfaces, exceptions, enums or subclassed classes", async () => {
		const method = (n: string) => [`    def ${n}(self, x):`, "        return x"];
		const body = ["a", "b", "c", "d", "e", "f"].flatMap(method);
		const cases: Record<string, string> = {
			"record.py": join(["from dataclasses import dataclass", "@dataclass", "class R:", ...body]),
			"proto.py": join(["from typing import Protocol", "class P(Protocol):", ...body]),
			"error.py": join(["class E(Exception):", ...body]),
			"enum.py": join(["from enum import Enum", "class C(Enum):", ...body]),
			"base.py": join(["class Base:", ...body]),
			"child.py": "from base import Base\nclass Child(Base):\n    pass\n",
		};
		expect(await shallow(cases)).toEqual([]);
	});

	test("lets only super calls count for a class with an external base", async () => {
		const method = (n: string) => [
			`    def ${n}(self, key):`,
			`        return self._inner.${n}(key)`,
		];
		const external = join(["class Box(Other):", ...["a", "b", "c"].flatMap(method)]);
		expect(await shallow({ "t.py": external })).toEqual([]);
		const superCalls = (n: string) => [
			`    def ${n}(self, key):`,
			`        return super().${n}(key)`,
		];
		const sup = join(["class Archive(ZipFile):", ...["a", "b", "c"].flatMap(superCalls)]);
		expect((await shallow({ "t.py": sup }))[0]?.facts?.rules).toEqual(["S1"]);
	});

	test("lets only same-name forwards count for a structural conformer", async () => {
		const protocol = [
			"from typing import Protocol",
			"class Store(Protocol):",
			"    def get(self, key): ...",
			"    def put(self, key): ...",
			"    def drop(self, key): ...",
		];
		const thin = join([
			...protocol,
			"class Memory:",
			"    def __init__(self, data):",
			"        self._data = data",
			"    def get(self, key):",
			"        return self._data.fetch(key)",
			"    def put(self, key):",
			"        return self._data.store(key)",
			"    def drop(self, key):",
			"        return self._data.erase(key)",
		]);
		expect(await shallow({ "t.py": thin })).toEqual([]);
		const forwarding = thin
			.replace("fetch", "get")
			.replace("store", "put")
			.replace("erase", "drop");
		expect((await shallow({ "t.py": forwarding }))[0]?.facts?.rules).toEqual(["S1"]);
	});

	test("never reports a finding as strong", async () => {
		const source = join(["class Gateway:", ...forwards(["get", "put", "drop"])]);
		const found = await shallow({ "t.py": source });
		expect(found.map((f) => f.facts?.confidence)).toEqual(["advisory"]);
		const witnesses = found[0]?.facts?.witnesses as { confidence: string }[];
		expect(witnesses.map((w) => w.confidence)).toEqual(["advisory"]);
	});

	test("needs three pass-through methods", async () => {
		expect(await shallow({ "t.py": join(["class Two:", ...forwards(["get", "put"])]) })).toEqual(
			[],
		);
	});

	test("skips test sources", async () => {
		const source = join(["class Gateway:", ...forwards(["get", "put", "drop"])]);
		expect(await shallow({ "test_gateway.py": source })).toEqual([]);
	});

	test("skips classes rewritten by a class decorator or an attribute hook", async () => {
		const body = forwards(["get", "put", "drop"]);
		const decorated = join(["@create_proxy_methods", "class Proxy:", ...body]);
		expect(await shallow({ "a.py": decorated })).toEqual([]);
		const hooked = join([
			"class Proxy:",
			"    def __getattr__(self, name):",
			"        return name",
			...body,
		]);
		expect(await shallow({ "b.py": hooked })).toEqual([]);
	});

	test("skips namespaces of static and class methods", async () => {
		const method = (n: string) => [
			"    @staticmethod",
			`    def ${n}(key):`,
			`        return other.${n}(key)`,
		];
		expect(
			await shallow({ "t.py": join(["class Tools:", ...["a", "b", "c"].flatMap(method)]) }),
		).toEqual([]);
	});

	test("does not count forwards to a delegate that is a property or method of the class", async () => {
		const source = join([
			"class Lazy:",
			"    @property",
			"    def _inner(self):",
			"        return make()",
			...forwards(["get", "put", "drop"]),
		]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("does not count mirrors that do other work around the call", async () => {
		const wrap = (extra: string[]) =>
			join([
				"class Wrap:",
				"    def __init__(self, inner):",
				"        self._inner = inner",
				...["a", "b", "c"].flatMap((n) => [
					`    def ${n}(self, key):`,
					...extra,
					`        return self._inner.${n}(key)`,
				]),
			]);
		expect(await shallow({ "w.py": wrap(["        self.hits = 1"]) })).toEqual([]);
		expect(await shallow({ "x.py": wrap(["        audit(key)"]) })).toEqual([]);
		expect(await shallow({ "y.py": wrap(["        raise_if_bad(key)"]) })).toEqual([]);
		expect(
			await shallow({ "z.py": wrap(["        if not key:", "            raise KeyError(key)"]) }),
		).toEqual([]);
	});

	test("lets a mirror wrap its arguments in builtin calls but not other calls", async () => {
		const wrap = (arg: string) =>
			join([
				"class Wrap:",
				"    def __init__(self, inner):",
				"        self._inner = inner",
				...["a", "b", "c"].flatMap((n) => [
					`    def ${n}(self, key):`,
					`        return self._inner.${n}(${arg})`,
				]),
			]);
		expect((await shallow({ "t.py": wrap("str(key)") }))[0]?.facts?.passThroughMethods).toBe(3);
		expect(await shallow({ "u.py": wrap("convert(key)") })).toEqual([]);
	});

	test("lets a super mirror be the call alone", async () => {
		const method = (n: string, pre: string[]) => [
			`    def ${n}(self, key=None):`,
			...pre,
			`        return super().${n}(key)`,
		];
		const make = (pre: string[]) =>
			join(["class Box(Other):", ...["a", "b", "c"].flatMap((n) => method(n, pre))]);
		expect((await shallow({ "t.py": make([]) }))[0]?.facts?.passThroughMethods).toBe(3);
		expect(await shallow({ "u.py": make(["        key = key or 1"]) })).toEqual([]);
	});

	test("exempts a facade over an in-file class even when that class is public", async () => {
		const source = join([
			"class Engine:",
			"    def get(self, key):",
			"        return key",
			"class Facade:",
			"    def __init__(self):",
			"        self._engine = Engine()",
			...forwards(["get", "put", "drop"], "_engine"),
		]);
		expect(await shallow({ "t.py": source })).toEqual([]);
	});

	test("matches pydantic dataclasses as records", async () => {
		const source = join([
			"from pydantic import dataclasses",
			"@pydantic.dataclasses.dataclass",
			"class R:",
			"    def __init__(self, inner):",
			"        self._inner = inner",
			...forwards(["get", "put", "drop"]),
		]);
		expect(await shallow({ "t.py": source })).toHaveLength(1);
	});

	test("does not count forwards to a function or class defined in the same file", async () => {
		const make = (callee: string) =>
			join([
				"def helper(x):",
				"    return x",
				"class Local:",
				"    def __init__(self, x):",
				"        self.x = x",
				"class Facade:",
				...["a", "b", "c"].flatMap((n) => [
					`    def ${n}(self, x):`,
					`        return ${callee}(x)`,
				]),
			]);
		expect(await shallow({ "f.py": make("helper") })).toEqual([]);
		expect(await shallow({ "g.py": make("Local") })).toEqual([]);
		expect(await shallow({ "h.py": make("elsewhere") })).toHaveLength(1);
	});

	test("needs two public methods", async () => {
		expect(await shallow({ "t.py": join(["class One:", ...forwards(["get"])]) })).toEqual([]);
	});
});
