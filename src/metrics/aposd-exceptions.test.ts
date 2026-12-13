import { describe, expect, test } from "bun:test";
import { auditWorkspace } from "../audit/index.ts";
import { cleanupRoots, findings, kind, workspace } from "./aposd-fixtures.ts";

cleanupRoots();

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

	const density = async (source: string) =>
		kind(await findings({ "e.py": source }), "aposd.exception-density");

	/** One function holding `count` handlers of `type` that each do `body`. */
	const ladder = (count: number, type: string, body = "value = None") =>
		join([
			"def read(x):",
			"    value = 0",
			...Array.from({ length: count }, () => [
				"    try:",
				"        value = load(x)",
				`    except ${type}:`,
				`        ${body}`,
			]).flat(),
			"    return value",
		]);

	test("flags four default handlers sharing one outcome in a function, advisory only", async () => {
		const found = await density(ladder(5, "OSError"));
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({
			confidence: "advisory",
			rules: ["R2"],
			handlers: 5,
			avoidableW1a: 4,
		});
		const witnesses = found[0]?.facts?.witnesses as { members: { subRules: string[] }[] }[];
		expect(witnesses[0]?.members.every((m) => m.subRules.includes("W1a"))).toBe(true);
	});

	test("ignores logging and pass when comparing outcomes", async () => {
		const body = ["    try:", "        value = load(x)", "    except OSError:"];
		const source = join([
			"def read(x):",
			"    value = 0",
			...[...body, "        log.warning('a')", "        value = None"],
			...[...body, "        value = None"],
			...[...body, "        pass", "        value = None"],
			...[...body, "        logger.error('c')", "        value = None"],
			...[...body, "        value = None"],
			"    return value",
		]);
		expect((await density(source))[0]?.facts?.rules).toEqual(["R2"]);
	});

	test("needs four repeated default handlers in one function for the W1a sub-rule", async () => {
		expect(await density(ladder(3, "OSError"))).toEqual([]);
		const fallbacks = join([
			"def parse(x):",
			"    try:",
			"        return int(x)",
			"    except ValueError:",
			"        pass",
			"    try:",
			"        return float(x)",
			"    except ValueError:",
			"        pass",
			"    return None",
		]);
		expect(await density(fallbacks)).toEqual([]);
	});

	test("does not flag handlers that act on the exception or are a small share", async () => {
		expect(
			await density(ladder(5, "OSError", "value = str(e)").replace("OSError", "OSError as e")),
		).toEqual([]);
		expect(await density(ladder(5, "OSError", "raise Missing()"))).toEqual([]);
		const quiet = Array.from({ length: 24 }, (_, i) => `def f${i}(x):\n    return x`);
		expect(await density(join([ladder(5, "OSError"), ...quiet]))).toHaveLength(1);
		const others = Array.from({ length: 13 }, (_, i) => guarded(`g${i}`, "log(e)\n        raise"));
		expect(await density(join([ladder(5, "OSError"), ...others]))).toEqual([]);
	});

	test("counts default handlers of module-defined exceptions the function does not raise", async () => {
		const handler = (n: number) => [
			`def f${n}(x):`,
			"    try:",
			"        return load(x)",
			"    except AppError:",
			`        return ${n}`,
		];
		const source = join([
			"class AppError(Exception):",
			"    pass",
			...[0, 1, 2, 3].flatMap(handler),
		]);
		const found = await density(source);
		expect(found[0]?.facts).toMatchObject({
			confidence: "advisory",
			rules: ["R2"],
			avoidableW2: 4,
			avoidableW1a: 0,
		});
	});

	test("reports narrow lookup defaults as advisory only", async () => {
		const handler = (n: number) => [
			`def f${n}(x):`,
			"    try:",
			"        return load(x)",
			"    except KeyError:",
			`        return ${n}`,
		];
		const found = await density(join([0, 1, 2, 3].flatMap(handler)));
		expect(found[0]?.facts).toMatchObject({ confidence: "advisory", rules: ["R2w"] });
	});

	test("flags translation into more module-defined exception types than types caught, advisory only", async () => {
		const handler = (type: string, to: string) => [
			`def to_${to}(x):`,
			"    try:",
			"        return load(x)",
			`    except ${type}:`,
			`        raise ${to}()`,
		];
		const classes = ["A", "B", "C"].map((n) => `class ${n}Error(Exception):\n    pass`);
		const calls: [string, string][] = [
			["OSError", "AError"],
			["OSError", "BError"],
			["KeyError", "CError"],
		];
		const source = join([...classes, ...calls.flatMap(([t, to]) => handler(t, to))]);
		expect((await density(source))[0]?.facts).toMatchObject({
			confidence: "advisory",
			rules: ["R3"],
		});
		const oneToOne = source.replace(
			"except OSError:\n        raise BError",
			"except ValueError:\n        raise BError",
		);
		const rulesOf = async (text: string) => (await density(text)).flatMap((f) => f.facts?.rules);
		expect(await rulesOf(oneToOne)).not.toContain("R3");
		const collapsed = source.replace(/BError\(\)/, "AError()").replace(/CError\(\)/, "AError()");
		expect(await rulesOf(collapsed)).not.toContain("R3");
	});

	test("flags log-and-rethrow in three calling layers, advisory only", async () => {
		const layer = (name: string, callee: string) => [
			`def ${name}(x):`,
			"    try:",
			`        return ${callee}(x)`,
			"    except OSError:",
			"        log.exception('failed')",
			"        raise",
		];
		const source = join([
			...layer("top", "middle"),
			...layer("middle", "bottom"),
			...layer("bottom", "load"),
		]);
		expect((await density(source))[0]?.facts).toMatchObject({
			confidence: "advisory",
			rules: ["R4"],
		});
		const apart = source.replace("middle(x)", "other(x)").replace("bottom(x)", "other(x)");
		expect(await density(apart)).toEqual([]);
		const shadowed = source.replace("def top(x):", "def top(x, middle=None):");
		expect(await density(shadowed)).toEqual([]);
		const oneLink = source.replace("bottom(x)", "other(x)");
		expect(await density(oneLink)).toEqual([]);
	});

	test("follows self-method calls between layers of one class", async () => {
		const layer = (name: string, callee: string) => [
			`    def ${name}(self, x):`,
			"        try:",
			`            return self.${callee}(x)`,
			"        except OSError:",
			"            log.exception('failed')",
			"            raise",
		];
		const source = join([
			"class Service:",
			...layer("top", "middle"),
			...layer("middle", "bottom"),
			...layer("bottom", "load"),
		]);
		expect((await density(source))[0]?.facts?.rules).toEqual(["R4"]);
	});

	test("matches a logger as a word of the receiver, not a substring", async () => {
		const layer = (name: string, callee: string, receiver: string) => [
			`def ${name}(x):`,
			"    try:",
			`        return ${callee}(x)`,
			"    except OSError:",
			`        ${receiver}.exception('failed')`,
			"        raise",
		];
		const make = (receiver: string) =>
			join([
				...layer("top", "middle", receiver),
				...layer("middle", "bottom", receiver),
				...layer("bottom", "load", receiver),
			]);
		expect((await density(make("self._logger")))[0]?.facts?.rules).toEqual(["R4"]);
		expect(await density(make("catalog"))).toEqual([]);
	});

	test("flags whole-function blanket handlers and suppress as advisory", async () => {
		const blanket = (name: string) => [
			`def ${name}(x):`,
			"    try:",
			"        return load(x)",
			"    except Exception:",
			"        return None",
		];
		const suppressed = [
			"def clean(x):",
			"    with contextlib.suppress(Exception):",
			"        remove(x)",
		];
		const found = await density(join([...blanket("a"), ...suppressed]));
		expect(found[0]?.facts).toMatchObject({ confidence: "advisory", rules: ["R1"] });
		expect(found[0]?.facts?.members as unknown[]).toHaveLength(2);
		expect(await density(join(blanket("a")))).toEqual([]);
		expect(
			await density(
				join([
					...blanket("a"),
					...suppressed.map((l) => l.replace("Exception", "FileNotFoundError")),
				]),
			),
		).toEqual([]);
	});

	test("ignores handlers that run at import time", async () => {
		const source = `${ladder(5, "OSError").replace("def read(x):", "if True:")}`;
		expect(await density(source)).toEqual([]);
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
