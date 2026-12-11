import { describe, expect, test } from "bun:test";
import type { ChangedFile } from "./gate.ts";
import { buildLedger, type CommitDiff } from "./ledger.ts";

const file = (path: string, added: string[] = [], removed: string[] = []): ChangedFile => ({
	path,
	status: "M",
	similarity: null,
	added,
	removed,
});

describe("review ledger", () => {
	const small = (path: string): ChangedFile => file(path, ["    x = 1"]);
	const big = (path: string): ChangedFile =>
		file(
			path,
			Array.from({ length: 9 }, (_, i) => `y${i} = 1`),
		);

	test("counts the run of exempt commits since the last gated one and forces review at the limit", () => {
		const commits: CommitDiff[] = [
			...Array.from({ length: 10 }, (_, i) => ({ sha: `e${i}`, files: [small("m.py")] })),
			{ sha: "gated", files: [big("m.py")] },
			{ sha: "older", files: [small("m.py")] },
		];
		const [entry] = buildLedger(commits, new Map([["m.py", 1000]]));
		expect(entry).toMatchObject({ path: "m.py", exemptCommits: 10, forced: true });
	});

	test("a commit with a design note ends the run so a forced module can be cleared", () => {
		const tiny = (sha: string, message = ""): CommitDiff => ({
			sha,
			message,
			files: [file("m.py", ["a = 1", "b = 2", "c = 3"])],
		});
		const run = [tiny("d", "bump\n\n## Design note\nreviewed"), tiny("c"), tiny("b"), tiny("a")];
		const sizes = new Map([["m.py", 60]]);
		expect(buildLedger(run, sizes)).toEqual([]);
		expect(buildLedger([tiny("c"), tiny("b"), tiny("a")], sizes)[0]?.forced).toBe(true);
	});

	test("forces review on the share rule only for a run of 3+ commits in a module of 50+ lines", () => {
		const one = (sha: string): CommitDiff => ({
			sha,
			files: [file("m.py", ["a = 1", "b = 2", "c = 3"])],
		});
		const three = [one("a"), one("b"), one("c")];
		expect(buildLedger(three, new Map([["m.py", 60]]))[0]?.forced).toBe(true);
		expect(buildLedger(three, new Map([["m.py", 600]]))[0]?.forced).toBe(false);
		expect(buildLedger(three, new Map([["m.py", 30]]))[0]?.forced).toBe(false);
		expect(buildLedger([one("a")], new Map([["m.py", 60]]))[0]?.forced).toBe(false);
	});
});
