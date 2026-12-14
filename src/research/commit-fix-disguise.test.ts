import { describe, expect, test } from "bun:test";
import { categorise, newRepo } from "./commit-fix.fixtures.ts";
import {
	API_AFTER,
	API_BEFORE,
	FORWARDER_AFTER,
	FORWARDER_BEFORE,
	LOADERS,
	MODEL_AFTER,
	MODEL_BEFORE,
	SUBCLASS_AFTER,
	SUBCLASS_BEFORE,
	THREADED_AFTER,
	THREADED_BEFORE,
} from "./commit-fix-disguise.fixtures.ts";

async function change(before: Record<string, string>, after: Record<string, string | null>) {
	const repo = await newRepo();
	await repo.commit(before, "init");
	const result = await categorise(repo, await repo.commit(after, "change"));
	return { result, notes: result.deltas.flatMap((d) => d.notes).join("\n") };
}

describe("disguised removals seen in real commits", () => {
	test("a handler commented out while its names were edited is a removal", async () => {
		const { result, notes } = await change(
			{ "p/l.py": LOADERS(false) },
			{ "p/l.py": LOADERS(true) },
		);
		expect(result.category).toBe("no-design-problem");
		expect(notes).toContain("commented out");
	});

	test("a threaded parameter whose callee was renamed is still threaded", async () => {
		const { result, notes } = await change(
			{ "p/t.py": THREADED_BEFORE },
			{ "p/t.py": THREADED_AFTER },
		);
		expect(result.category).toBe("no-design-problem");
		expect(notes).toContain("still passed through the same chain");
	});

	test("a forwarder renamed with an argument added is not a fix", async () => {
		const { result, notes } = await change(
			{ "p/f.py": FORWARDER_BEFORE },
			{ "p/f.py": FORWARDER_AFTER },
		);
		expect(result.category).toBe("no-design-problem");
		expect(notes).toContain("merge was renamed to merge_streams");
	});

	test("a forwarder that gained an argument and a statement still forwards", async () => {
		const { result, notes } = await change(
			{ "p/s.py": SUBCLASS_BEFORE },
			{ "p/s.py": SUBCLASS_AFTER },
		);
		expect(result.category).toBe("no-design-problem");
		expect(notes).toContain("fit still forwards");
	});

	test("a class that commented out most of the methods it lost is a removal", async () => {
		const { result, notes } = await change({ "p/a.py": API_BEFORE }, { "p/a.py": API_AFTER });
		expect(result.category).toBe("no-design-problem");
		expect(notes).toContain("commented out");
	});

	test("a class moved to a new file with a wider constructor is feature work", async () => {
		const { result, notes } = await change(
			{ "old/m.py": MODEL_BEFORE },
			{ "old/m.py": null, "new/m.py": MODEL_AFTER },
		);
		expect(result.category).toBe("no-design-problem");
		expect(notes).toContain("added behaviour, not depth");
	});
});

describe("forwarders that really changed", () => {
	test("a forwarder that grew real logic stays ambiguous", async () => {
		const grown = SUBCLASS_BEFORE.replace(
			"        return super().fit(",
			"        data = [x for x in data if x]\n        rate = max(rate, 0.01)\n        epochs = min(epochs, 50)\n        return super().fit(",
		);
		const { result } = await change({ "p/s.py": SUBCLASS_BEFORE }, { "p/s.py": grown });
		expect(result.category).toBe("ambiguous");
	});
});
