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
