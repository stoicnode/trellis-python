import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRuff } from "./ruff.ts";

const roots: string[] = [];
afterAll(async () => {
	await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function dir(files: Record<string, string> = {}): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-ruff-"));
	roots.push(root);
	for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
	return root;
}

/** A stub process boundary: prints the version for --version and `body` otherwise. */
async function stub(version: string, body: string, exit = 1): Promise<string> {
	const root = await dir();
	const path = join(root, "ruff-stub");
	await writeFile(
		path,
		`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "ruff ${version}"; exit 0; fi\ncat <<'EOF'\n${body}\nEOF\nexit ${exit}\n`,
	);
	await chmod(path, 0o755);
	return path;
}

const SOURCE = "def f(x):\n    # y = 1\n    return x\n";
const supported = "0.17.7";
const real = Bun.which("ruff");
const realSupported =
	real !== null &&
	Bun.spawnSync([real, "--version"]).stdout.toString().trim().startsWith("ruff 0.16.");

describe("runRuff", () => {
	test.skipIf(!realSupported)("categorizes real ruff findings deterministically", async () => {
		const root = await dir({ "a.py": SOURCE });
		const first = await runRuff(root, ["a.py"]);
		expect(first.state).toBe("complete");
		if (first.state !== "complete") return;
		expect(first.counts.annotations).toBeGreaterThan(0);
		expect(first.counts["commented-out-code"]).toBe(1);
		expect(first.items.every((item) => item.path === "a.py")).toBe(true);
		expect(await runRuff(root, ["a.py"])).toEqual(first);
	});

	test("reports unavailable when ruff is missing from the supplied path", async () => {
		const root = await dir({ "a.py": SOURCE });
		const result = await runRuff(root, ["a.py"], { executable: "/nonexistent/ruff" });
		expect(result.state).toBe("unavailable");
	});

	test("reports unavailable for an unsupported version", async () => {
		const root = await dir({ "a.py": SOURCE });
		const path = await stub("9.9.9", "[]", 0);
		const result = await runRuff(root, ["a.py"], { executable: path });
		expect(result).toMatchObject({ state: "unavailable" });
	});

	test("reports incomplete for malformed output", async () => {
		const root = await dir({ "a.py": SOURCE });
		const path = await stub(supported, "not json");
		const result = await runRuff(root, ["a.py"], { executable: path });
		expect(result).toMatchObject({ state: "incomplete", reason: expect.stringContaining("JSON") });
	});

	test("reports incomplete for an error exit", async () => {
		const root = await dir({ "a.py": SOURCE });
		const path = await stub(supported, "[]", 2);
		expect((await runRuff(root, ["a.py"], { executable: path })).state).toBe("incomplete");
	});

	test("rejects files outside the root and non-Python files", async () => {
		const root = await dir();
		expect((await runRuff(root, ["../x.py"])).state).toBe("incomplete");
		expect((await runRuff(root, ["a.txt"])).state).toBe("incomplete");
		expect((await runRuff(root, [])).state).toBe("not-applicable");
		expect((await runRuff(root, ["tests/test_a.py", "conftest.py"])).state).toBe("not-applicable");
	});

	test("sorts and counts stubbed findings and drops unknown rules as incomplete", async () => {
		const root = await dir({ "a.py": SOURCE });
		const item = (code: string, row: number) =>
			`{"code":"${code}","message":"m","filename":"${join(root, "a.py")}","location":{"row":${row}}}`;
		const ok = await stub(supported, `[${item("N802", 3)},${item("D100", 1)}]`);
		const result = await runRuff(root, ["a.py"], { executable: ok });
		expect(result.state === "complete" && result.items.map((i) => i.code)).toEqual([
			"D100",
			"N802",
		]);
		const bad = await stub(supported, `[${item("E501", 1)}]`);
		expect((await runRuff(root, ["a.py"], { executable: bad })).state).toBe("incomplete");
	});
});
