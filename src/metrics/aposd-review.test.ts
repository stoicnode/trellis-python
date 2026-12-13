import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../audit/index.ts";
import { compareReports } from "../compare/compare.ts";
import { cleanupRoots, findings, kind, roots, workspace } from "./aposd-fixtures.ts";

cleanupRoots();

describe("aposd review regressions", () => {
	test("explores shared callees once instead of once per path", async () => {
		const lines: string[] = [];
		for (let i = 0; i < 40; i += 1)
			lines.push(`def f${i}(ctx):`, `    f${i + 1}(ctx)`, `    return f${i + 1}(ctx)`);
		lines.push("def f40(ctx):", "    return ctx.v", "");
		const started = Date.now();
		const found = kind(await findings({ "c.py": lines.join("\n") }), "aposd.pass-through-variable");
		expect(Date.now() - started).toBeLessThan(5000);
		expect(found).toHaveLength(1);
		expect(found[0]?.facts?.intermediates).toBe(40);
	});

	test("never flags data-only or single-method classes", async () => {
		const files: Record<string, string> = {};
		for (let i = 0; i < 12; i += 1)
			files[`d${i}.py`] =
				`class D${i}:\n${Array.from({ length: 8 }, (_, n) => `    f${n}: int = 0`).join("\n")}\n`;
		expect(kind(await findings(files), "aposd.shallow-module")).toEqual([]);
		const single: Record<string, string> = {};
		for (let i = 0; i < 20; i += 1)
			single[`t${i}.py`] =
				`class T${i}:\n    def run(self, ${Array.from({ length: 8 }, (_, n) => `a${n}`).join(", ")}):\n        return a0\n`;
		expect(kind(await findings(single), "aposd.shallow-module")).toEqual([]);
	});

	test("gives property getters and setters distinct owners", async () => {
		const all = await findings({
			"w.py": [
				"class W:",
				"    @property",
				"    def size(self):",
				"        return self._i.get_size()",
				"    @size.setter",
				"    def size(self, value):",
				"        self._i.set_size(value)",
				"",
			].join("\n"),
		});
		const owners = kind(all, "aposd.pass-through-method").map((f) => f.facts?.ownerKey);
		expect(owners).toEqual(["class:W/function:size", "class:W/function:size@setter"]);
	});

	test("skips closures, lookups, builtins and swapped keyword arguments", async () => {
		const all = await findings({
			"w.py": [
				"import datetime",
				"def deco(fn):",
				"    def wrapper(*args, **kwargs):",
				"        return fn(*args, **kwargs)",
				"    return wrapper",
				"def now():",
				"    return datetime.datetime.now()",
				"def show(msg):",
				"    print(msg)",
				"class S:",
				"    def swap(self, a, b):",
				"        return self.x.g(b=a, a=b)",
				"",
			].join("\n"),
		});
		expect(kind(all, "aposd.pass-through-method")).toEqual([]);
	});

	test("withholds aposd deltas when the review was enabled or changed between reports", async () => {
		const files = { "w.py": "class W:\n    def a(self, x):\n        return self.i.a(x)\n" };
		const baseline = await auditWorkspace(await workspace(files, false));
		const current = await auditWorkspace(await workspace(files, true));
		const diff = compareReports(baseline, current);
		expect(diff.compatibility.caveats.map((c) => c.message).join()).toContain("aposd");
		expect((diff.findings?.new ?? []).filter((f) => f.kind.startsWith("aposd."))).toEqual([]);
		expect((diff.metrics ?? []).filter((m) => m.id.startsWith("aposd."))).toEqual([]);
	});
});

describe("aposd Fable review fixes", () => {
	const variable = (all: Awaited<ReturnType<typeof findings>>) =>
		kind(all, "aposd.pass-through-variable");

	test("does not confirm a chain when a hop also hands the value to an unresolved call", async () => {
		const source = [
			"def f(x):",
			"    log.info(x)",
			"    return g(x)",
			"def g(x):",
			"    return h(x)",
			"def h(x):",
			"    return x + 1",
			"",
		].join("\n");
		expect(variable(await findings({ "c.py": source }))).toEqual([]);
	});

	test("does not resolve a call to a name the caller binds itself", async () => {
		const source = [
			"def rule(fn):",
			"    return fn.go()",
			"def top(data):",
			"    return mid(data)",
			"def mid(data):",
			"    for rule in RULES:",
			"        rule(data)",
			"",
		].join("\n");
		expect(variable(await findings({ "c.py": source }))).toEqual([]);
	});

	test("finds the longer chain whichever root is searched first under mutual recursion", async () => {
		const source = [
			"def r2(x):",
			"    return bb(x)",
			"def r1(x):",
			"    return aa(x)",
			"def aa(x):",
			"    return bb(x)",
			"def bb(x):",
			"    aa(x)",
			"    return cc(x)",
			"def cc(x):",
			"    return x.use()",
			"",
		].join("\n");
		const roots = variable(await findings({ "c.py": source })).map((f) => f.facts?.parameter);
		expect(roots.length).toBe(2);
	});

	test("terminates on densely mutually recursive visitors", async () => {
		const lines: string[] = [];
		for (let i = 0; i < 14; i += 1) {
			lines.push(`def v${i}(ctx, node):`);
			for (let j = 0; j < 14; j += 1) if (j !== i) lines.push(`    v${j}(ctx, node)`);
			lines.push("    return ctx");
		}
		const started = Date.now();
		await findings({ "c.py": `${lines.join("\n")}\n` });
		expect(Date.now() - started).toBeLessThan(5000);
	});

	test("excludes abstract interfaces from shallow-module ranking", async () => {
		const files: Record<string, string> = {};
		for (let i = 0; i < 10; i += 1)
			files[`i${i}.py`] = [
				"from abc import ABC, abstractmethod",
				`class I${i}(ABC):`,
				...Array.from(
					{ length: 8 },
					(_, n) => `    @abstractmethod\n    def m${n}(self, a):\n        ...`,
				),
				"",
			].join("\n");
		for (let i = 0; i < 10; i += 1)
			files[`s${i}.py`] =
				`class S${i}:\n${Array.from({ length: 8 }, (_, n) => `    def m${n}(self):\n        raise NotImplementedError`).join("\n")}\n`;
		expect(kind(await findings(files), "aposd.shallow-module")).toEqual([]);
	});

	test("records interface evidence and skips constructor and marked-override forwarders", async () => {
		const all = await findings({
			"w.py": [
				"from typing import override",
				"class Base:",
				"    def read(self, a):",
				"        return a",
				"class W(Base):",
				"    def read(self, a):",
				"        return self._i.read(a)",
				"    @override",
				"    def other(self, a):",
				"        return self._i.other(a)",
				"    @classmethod",
				"    def from_parts(cls, a, b):",
				"        return cls(a, b)",
				"    def locate(self, a):",
				"        return self.where().find(a)",
				"def make(a, b):",
				"    return Point(a, b)",
				"",
			].join("\n"),
		});
		const methods = kind(all, "aposd.pass-through-method");
		expect(methods.map((f) => f.facts?.name).sort()).toEqual(["locate", "make", "read"]);
		expect(methods.find((f) => f.facts?.name === "read")?.facts).toMatchObject({
			classBases: ["Base"],
			overridesLocalBase: true,
			delegateKind: "self-attribute",
		});
		expect(methods.find((f) => f.facts?.name === "locate")?.facts?.delegateKind).toBe("other");
		expect(methods.find((f) => f.facts?.name === "make")?.facts).toMatchObject({
			targetIsLocalClass: false,
		});
	});

	test.each([
		"aposd.shallow-module",
		"aposd.exception-density",
	])("rejects the advisory %s kind in failOnNew", async (advisory) => {
		const root = await mkdtemp(join(tmpdir(), "trellis-aposd-"));
		roots.push(root);
		await writeFile(join(root, "trellis.yaml"), `policy:\n  failOnNew:\n    - ${advisory}\n`);
		await expect(auditWorkspace(root)).rejects.toThrow(/cannot gate/);
	});
});

describe("aposd cross-file base evidence", () => {
	test("excludes Enum classes and subclasses of workspace interfaces from shallow ranking", async () => {
		const files: Record<string, string> = {
			"base.py": [
				"class Reader:",
				...Array.from(
					{ length: 8 },
					(_, n) => `    def m${n}(self, a):\n        raise NotImplementedError`,
				),
				"",
			].join("\n"),
		};
		for (let i = 0; i < 6; i += 1)
			files[`e${i}.py`] =
				`from enum import Enum\nclass E${i}(Enum):\n${Array.from({ length: 9 }, (_, n) => `    V${n} = ${n}`).join("\n")}\n`;
		for (let i = 0; i < 6; i += 1)
			files[`s${i}.py`] =
				`from base import Reader\nclass S${i}(Reader):\n    def extra(self, ${Array.from({ length: 8 }, (_, n) => `a${n}`).join(", ")}):\n        return a0\n`;
		expect(kind(await findings(files), "aposd.shallow-module")).toEqual([]);
	});

	test("records overrides of bases defined in other files and the bases it cannot resolve", async () => {
		const all = await findings({
			"base.py": "class Handler:\n    def handle(self, a):\n        return a\n",
			"impl.py": [
				"from base import Handler",
				"import other",
				"class Impl(Handler, other.Mixin):",
				"    def handle(self, a):",
				"        return self._inner.handle(a)",
				"",
			].join("\n"),
		});
		expect(kind(all, "aposd.pass-through-method")[0]?.facts).toMatchObject({
			overridesLocalBase: false,
			overridesWorkspaceBase: true,
			externalBases: ["other.Mixin"],
		});
	});
});
