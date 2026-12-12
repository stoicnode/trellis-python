import { describe, expect, test } from "bun:test";
import { auditWorkspace } from "../audit/index.ts";
import { compareReports } from "../compare/compare.ts";
import { cleanupRoots, type Found, findings, kind, workspace } from "./aposd-fixtures.ts";

cleanupRoots();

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
