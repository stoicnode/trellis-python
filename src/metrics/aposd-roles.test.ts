import { describe, expect, test } from "bun:test";
import { cleanupRoots, type Found, findings, kind } from "./aposd-fixtures.ts";

cleanupRoots();

const TAG = ["class Tag:", "    def to_python(self, value):", "        raise NotImplementedError"];
const names = (all: readonly Found[], k = "aposd.pass-through-method") =>
	kind(all, k)
		.map((f) => String(f.facts?.name))
		.sort();

describe("aposd pass-through method roles", () => {
	test("does not flag an abstract slot bound to a free function", async () => {
		const all = await findings({
			"t.py": [
				...TAG,
				"class UuidTag(Tag):",
				"    def to_python(self, value):",
				"        return UUID(value)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual([]);
	});

	test("still flags an override that forwards to a collaborator or overrides a concrete method", async () => {
		const all = await findings({
			"t.py": [
				...TAG,
				"class Proxy(Tag):",
				"    def to_python(self, value):",
				"        return self._inner.to_python(value)",
				"class Base:",
				"    def conv(self, v):",
				"        return iter(v)",
				"class Child(Base):",
				"    def conv(self, v):",
				"        return make(v)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual(["conv", "to_python"]);
	});

	test("resolves the abstract slot across files", async () => {
		const all = await findings({
			"a.py": `${TAG.join("\n")}\n`,
			"b.py":
				"from a import Tag\nclass UuidTag(Tag):\n    def to_python(self, value):\n        return UUID(value)\n",
		});
		expect(names(all)).toEqual([]);
	});

	test("does not flag a module-level factory for a private class", async () => {
		const all = await findings({
			"v.py": [
				"class _MinLen:",
				"    def __init__(self, n):",
				"        self.n = n",
				"def min_len(length):",
				'    """Build it."""',
				"    return _MinLen(length)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual([]);
	});

	test("still flags a factory for a public class or a forward to a private function", async () => {
		const all = await findings({
			"v.py": [
				"class Version:",
				"    def __init__(self, v):",
				"        self.v = v",
				"def parse(v):",
				"    return Version(v)",
				"def expect(a, b=True):",
				"    return _expect(a, b=b)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual(["expect", "parse"]);
	});

	test("does not flag a domain-named operation on a private container", async () => {
		const all = await findings({
			"c.py": [
				"class Stack:",
				"    _stack = []",
				"    def __init__(self):",
				"        self._pushed = []",
				"        self._defs = defaultdict(list)",
				"    def push(self, token):",
				"        self._pushed.append(token)",
				"    def pop_frame(self):",
				"        self._stack.pop()",
				"    def lookup(self, ref):",
				"        return self._defs.get(ref)",
				"    def save(self):",
				"        return self.__dict__.copy()",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual([]);
	});

	test("still flags a re-exported container method, a public attribute and a collaborator method", async () => {
		const all = await findings({
			"c.py": [
				"class Stack:",
				"    def __init__(self, client):",
				"        self._items = []",
				"        self._client = client",
				"    def append(self, item):",
				"        self._items.append(item)",
				"    def push(self, item):",
				"        self.items.append(item)",
				"    def stop(self):",
				"        self._done.set()",
				"    def add_to(self, x):",
				"        self._a.b.append(x)",
				"    def fetch(self, url):",
				"        return self._client.get(url)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual(["add_to", "append", "fetch", "push", "stop"]);
	});

	test("flags a same-named super forward even when documented", async () => {
		const all = await findings({
			"s.py": [
				"class Child(Base):",
				"    def build(self, a, **kw):",
				'        """Restated."""',
				"        return super().build(a, **kw)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual(["build"]);
	});

	test("does not exempt a factory for a private class nested in another class", async () => {
		const all = await findings({
			"v.py": [
				"class Outer:",
				"    class _Inner:",
				"        pass",
				"def make(x):",
				"    return _Inner(x)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual(["make"]);
	});

	test("does not exempt an override of a concrete overloaded base method", async () => {
		const all = await findings({
			"o.py": [
				"from typing import overload",
				"class Base:",
				"    @overload",
				"    def conv(self, v: int) -> int: ...",
				"    @overload",
				"    def conv(self, v: str) -> str: ...",
				"    def conv(self, v):",
				"        return v",
				"class Child(Base):",
				"    def conv(self, v):",
				"        return make(v)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual(["conv"]);
	});

	test("does not exempt when the nearest definer is concrete and a farther base is a stub", async () => {
		const all = await findings({
			"n.py": [
				"class Slot:",
				"    def conv(self, v):",
				"        raise NotImplementedError",
				"class Mid(Slot):",
				"    def conv(self, v):",
				"        return v",
				"class Leaf(Mid):",
				"    def conv(self, v):",
				"        return make(v)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual(["conv"]);
	});

	test("never resolves a class to itself as its own ancestor", async () => {
		const all = await findings({
			"i.py": ["class Foo(lib.Foo):", "    def conv(self, v):", "        return make(v)", ""].join(
				"\n",
			),
		});
		expect(kind(all, "aposd.pass-through-method")[0]?.facts).toMatchObject({
			overridesWorkspaceBase: false,
			externalBases: ["lib.Foo"],
		});
	});

	test("keeps exempt forwarders in the pass-through class count", async () => {
		const all = await findings({
			"q.py": [
				"class Q:",
				"    def __init__(self):",
				"        self._q = []",
				"    def push(self, x):",
				"        self._q.append(x)",
				"    def put(self, x):",
				"        self._q.append(x)",
				"    def stash(self, x):",
				"        self._q.append(x)",
				"",
			].join("\n"),
		});
		expect(names(all)).toEqual([]);
		const [cls] = kind(all, "aposd.pass-through-class");
		expect(cls?.facts?.dominantDelegateCount).toBe(3);
	});
});
