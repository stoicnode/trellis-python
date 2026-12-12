import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INJECTION_KINDS } from "../src/research/violation-injectors.ts";
import { formatTable, measurePackage, summarize, type Trial } from "./aposd-injection-recall.ts";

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
			policy: { command: `${COMMAND} && ! grep -rq _inject_a --include=*.py inventory` },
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

describe("summarize", () => {
	test("computes recall with a Wilson interval over valid injections only", () => {
		const trial = (status: Trial["status"]): Trial => ({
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
