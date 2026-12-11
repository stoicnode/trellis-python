import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../audit/index.ts";
import { compareReports } from "../compare/compare.ts";

const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace(files: Record<string, string>, enabled = true): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-aposd-"));
	roots.push(root);
	await writeFile(join(root, "trellis.yaml"), `aposd:\n  enabled: ${enabled}\n`);
	for (const [name, content] of Object.entries(files)) await writeFile(join(root, name), content);
	return root;
}

async function findings(files: Record<string, string>) {
	const report = await auditWorkspace(await workspace(files));
	return report.findings.filter((finding) => finding.kind.startsWith("aposd."));
}

type Found = Awaited<ReturnType<typeof findings>>[number];
const kind = (all: readonly Found[], name: string) => all.filter((f) => f.kind === name);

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

describe("aposd exception density", () => {
	const guarded = (name: string, body = "log(e)\n        return None") =>
		[
			`def ${name}(x):`,
			"    try:",
			"        return load(x)",
			"    except OSError as e:",
			`        ${body}`,
		].join("\n");

	test("flags dense try blocks and the same handler repeated across functions", async () => {
		const source = `${["a", "b", "c"].map((n) => guarded(n)).join("\n")}\n`;
		const all = await findings({ "e.py": source });
		expect(kind(all, "aposd.exception-density")[0]?.facts).toMatchObject({ tryBlocks: 3 });
		expect(kind(all, "aposd.repeated-handler")[0]?.facts).toMatchObject({ functions: 3 });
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
	function unit(name: string, params: number, body: number): string {
		const args = Array.from({ length: params }, (_, i) => `a${i}`).join(", ");
		const lines = Array.from({ length: body }, (_, i) => `        x${i} = ${i}`);
		return [`class ${name}:`, `    def run(self, ${args}):`, ...lines, ""].join("\n");
	}

	test("ranks the lowest-ratio unit in the bottom decile once ten units qualify", async () => {
		const files: Record<string, string> = {};
		for (let i = 0; i < 10; i += 1) files[`m${i}.py`] = unit(`C${i}`, 8, 10 + i * 10);
		const all = await findings(files);
		const shallow = kind(all, "aposd.shallow-module");
		expect(shallow.map((f) => f.path)).toEqual(["m0.py"]);
		expect(shallow[0]?.facts).toMatchObject({
			unitKind: "class",
			publicCallables: 1,
			requiredParams: 8,
		});
	});

	test("raises no finding below the population minimum", async () => {
		expect(kind(await findings({ "m.py": unit("C", 8, 2) }), "aposd.shallow-module")).toEqual([]);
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

	test("never flags data-only classes or more units than the decile rank", async () => {
		const files: Record<string, string> = {};
		for (let i = 0; i < 12; i += 1)
			files[`d${i}.py`] =
				`class D${i}:\n${Array.from({ length: 8 }, (_, n) => `    f${n}: int = 0`).join("\n")}\n`;
		expect(kind(await findings(files), "aposd.shallow-module")).toEqual([]);
		const tied: Record<string, string> = {};
		for (let i = 0; i < 20; i += 1)
			tied[`t${i}.py`] =
				`class T${i}:\n    def run(self, ${Array.from({ length: 8 }, (_, n) => `a${n}`).join(", ")}):\n        pass\n`;
		expect(kind(await findings(tied), "aposd.shallow-module")).toHaveLength(2);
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
