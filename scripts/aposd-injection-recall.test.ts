import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyPackage, testsPass, writableTarget } from "../src/research/injection-sandbox.ts";
import { INJECTION_KINDS } from "../src/research/violation-injectors.ts";
import {
	exitCodeFor,
	formatTable,
	measurePackage,
	summarize,
	type Trial,
} from "./aposd-injection-recall.ts";

const FIXTURES = resolve(import.meta.dir, "../corpus/aposd-injection-fixtures");
const roots: string[] = [];
afterEach(async () => {
	await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function copyOf(name: string): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-recall-test-"));
	roots.push(root);
	await cp(join(FIXTURES, name), root, { recursive: true });
	return root;
}

const COMMAND = "python3 -B -m unittest discover";
const options = { seed: "t", repeats: 1, kinds: INJECTION_KINDS };

describe("measurePackage", () => {
	test("detects every injected kind on each bundled fixture", async () => {
		for (const name of ["inventory", "textstats", "scheduler"]) {
			const trials = await measurePackage(name, join(FIXTURES, name), {
				...options,
				policy: { command: COMMAND },
			});
			expect(trials.map((t) => t.status)).toEqual(INJECTION_KINDS.map(() => "detected"));
		}
	});

	test("reports an injection whose tests fail as invalid and leaves it out of recall", async () => {
		const trials = await measurePackage("inventory", await copyOf("inventory"), {
			...options,
			kinds: ["aposd.pass-through-variable"],
			policy: { command: `${COMMAND} && ! grep -rq _inject_p0 --include=*.py inventory` },
		});
		expect(trials.map((t) => t.status)).toEqual(["invalid"]);
		const [row] = summarize(trials, ["aposd.pass-through-variable"]);
		expect(row).toMatchObject({ injected: 0, invalid: 1, recall: null });
	});

	test("reports a failing baseline instead of injecting", async () => {
		const trials = await measurePackage("inventory", await copyOf("inventory"), {
			...options,
			policy: { command: "false" },
		});
		expect(new Set(trials.map((t) => t.status))).toEqual(new Set(["baseline-failed"]));
	});

	test("never runs project tests without a command and marks results unverified", async () => {
		const root = await copyOf("scheduler");
		const marker = join(tmpdir(), `trellis-recall-marker-${process.pid}`);
		await writeFile(
			join(root, "tests/test_marker.py"),
			`import unittest\n\nclass M(unittest.TestCase):\n    def test_marker(self):\n        open(${JSON.stringify(marker)}, "w").close()\n`,
		);
		const trials = await measurePackage("scheduler", root, {
			...options,
			policy: { command: null },
		});
		expect(existsSync(marker)).toBe(false);
		expect(trials.every((t) => !t.testsRun && t.status === "detected")).toBe(true);
		expect(formatTable(summarize(trials, INJECTION_KINDS))).toContain("NOT run");
	});
});

describe("symlinks and copying", () => {
	test("never modifies a symlinked file that points outside the temp copy", async () => {
		const outside = await mkdtemp(join(tmpdir(), "trellis-recall-outside-"));
		const pkg = await mkdtemp(join(tmpdir(), "trellis-recall-link-"));
		roots.push(outside, pkg);
		const body = await readFile(join(FIXTURES, "inventory/inventory/store.py"), "utf8").catch(
			() => "def f(a, b):\n    return a + b\n",
		);
		await writeFile(join(outside, "target.py"), body);
		await mkdir(join(pkg, "lib"));
		await symlink(join(outside, "target.py"), join(pkg, "lib/linked.py"));
		const trials = await measurePackage("linked", pkg, { ...options, policy: { command: null } });
		expect(await readFile(join(outside, "target.py"), "utf8")).toBe(body);
		expect(trials.every((t) => t.status === "no-site")).toBe(true);
		const copy = await mkdtemp(join(tmpdir(), "trellis-recall-copy-"));
		roots.push(copy);
		await copyPackage(pkg, copy);
		expect(await writableTarget(copy, "lib/linked.py")).toBeNull();
	});

	test("skips VCS and environment directories by path segment only", async () => {
		const src = await mkdtemp(join(tmpdir(), "trellis-recall-seg-"));
		const dest = await mkdtemp(join(tmpdir(), "trellis-recall-segdest-"));
		roots.push(src, dest);
		await mkdir(join(src, ".venv"));
		await mkdir(join(src, "my.git.tools"));
		await writeFile(join(src, ".venv/x.py"), "x = 1\n");
		await writeFile(join(src, "my.git.tools/y.py"), "y = 1\n");
		await copyPackage(src, dest);
		expect(existsSync(join(dest, ".venv"))).toBe(false);
		expect(existsSync(join(dest, "my.git.tools/y.py"))).toBe(true);
	});
});

describe("test verification", () => {
	test("marks counted sites unverified when a canary does not fail the tests", async () => {
		const trials = await measurePackage("inventory", await copyOf("inventory"), {
			...options,
			kinds: ["aposd.pass-through-variable"],
			policy: { command: "true" },
		});
		expect(trials.map((t) => t.status)).toEqual(["detected"]);
		expect(trials.every((t) => t.verified === false)).toBe(true);
		const [row] = summarize(trials, ["aposd.pass-through-variable"]);
		expect(row?.unverified).toBe(1);
	});

	test("marks verified when the canary fails the tests", async () => {
		const trials = await measurePackage("inventory", await copyOf("inventory"), {
			...options,
			kinds: ["aposd.pass-through-variable"],
			policy: { command: COMMAND },
		});
		expect(trials.every((t) => t.verified === true)).toBe(true);
	});

	test("rejects an empty test command and runs with a minimal environment", async () => {
		expect(() => testsPass(tmpdir(), "  ")).toThrow("must not be empty");
		process.env.TRELLIS_LEAK = "1";
		expect(await testsPass(tmpdir(), '[ -z "$TRELLIS_LEAK" ]')).toBe(true);
		delete process.env.TRELLIS_LEAK;
	});
});

describe("exitCodeFor", () => {
	const t = (status: Trial["status"]): Trial => ({
		pkg: "p",
		kind: "aposd.repeated-handler",
		repeat: 0,
		status,
		testsRun: true,
	});
	test("is zero only when everything counted was detected", () => {
		expect(exitCodeFor([t("detected"), t("no-site")])).toBe(0);
		expect(exitCodeFor([t("detected"), t("missed")])).toBe(1);
		expect(exitCodeFor([t("detected"), t("invalid")])).toBe(1);
		expect(exitCodeFor([t("detected"), t("baseline-failed")])).toBe(1);
		expect(exitCodeFor([t("no-site")])).toBe(1);
		expect(exitCodeFor([])).toBe(1);
	});
});

describe("summarize", () => {
	test("counts repeats of one distinct site once", () => {
		const same = (repeat: number): Trial => ({
			pkg: "p",
			kind: "aposd.repeated-handler",
			repeat,
			status: "detected",
			testsRun: true,
			file: "a.py",
			line: 5,
			hash: "h",
		});
		const rows = summarize([same(0), same(1), same(2)], ["aposd.repeated-handler"]);
		expect(rows[0]).toMatchObject({ trials: 3, injected: 1, detected: 1 });
		expect(formatTable(rows)).toContain("1 of 1 distinct sites");
		expect(formatTable(rows)).toContain("invalid");
	});

	test("computes the pass rate with a Wilson interval over valid injections only", () => {
		let n = 0;
		const trial = (status: Trial["status"]): Trial => ({
			hash: `h${n++}`,
			pkg: "p",
			kind: "aposd.repeated-handler",
			repeat: 0,
			status,
			testsRun: true,
		});
		const [row] = summarize(
			[trial("detected"), trial("detected"), trial("missed"), trial("invalid")],
			["aposd.repeated-handler"],
		);
		expect(row?.injected).toBe(3);
		expect(row?.recall).toBeCloseTo(2 / 3);
		expect(row?.low).toBeLessThan(2 / 3);
		expect(row?.high).toBeGreaterThan(2 / 3);
	});
});
