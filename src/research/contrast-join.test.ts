import { afterEach, describe, expect, test } from "bun:test";
import { injectedTrees, type Trees } from "./contrast.fixtures.ts";
import { type Jury, joinJury } from "./contrast-join.ts";
import type { KeyRow } from "./contrast-types.ts";

let trees: Trees | null = null;
afterEach(async () => {
	await trees?.cleanup();
	trees = null;
});

type Label = "yes" | "no" | "unsure";

async function keyFor(pairs: string[]): Promise<KeyRow[]> {
	trees = await injectedTrees();
	const base = trees.contrast;
	return pairs.flatMap((pairId) =>
		(["violation", "clean"] as const).map((side) => ({
			id: `${pairId}-${side}`,
			pairId,
			side,
			source: base.source,
			repo: "r",
			path: base.violation.path,
			kind: base.kind,
			contrast: { ...base, pairId },
		})),
	);
}

const jury = (votes: Record<string, [Label, Label, Label]>): Jury => {
	const names = ["haiku", "opus", "sonnet"];
	return Object.fromEntries(
		names.map((name, at) => [
			name,
			Object.fromEntries(Object.entries(votes).map(([id, v]) => [id, v[at] ?? "unsure"])),
		]),
	) as Jury;
};

describe("joinJury", () => {
	test("keeps only the strict BEFORE yes and AFTER no majority and counts the rest", async () => {
		const key = await keyFor(["p1", "p2", "p3", "p4", "p5"]);
		const joined = joinJury(
			key,
			jury({
				"p1-violation": ["yes", "yes", "no"],
				"p1-clean": ["no", "no", "yes"],
				"p2-violation": ["yes", "yes", "yes"],
				"p2-clean": ["yes", "yes", "no"],
				"p3-violation": ["no", "no", "yes"],
				"p3-clean": ["no", "no", "no"],
				"p4-violation": ["no", "no", "no"],
				"p4-clean": ["yes", "yes", "yes"],
				"p5-violation": ["yes", "no", "unsure"],
				"p5-clean": ["no", "no", "no"],
			}),
		);
		expect(joined.contrasts.map((c) => c.pairId)).toEqual(["p1"]);
		expect(joined.contrasts[0]?.juryVotes).toEqual({
			violation: ["yes", "yes", "no"],
			clean: ["no", "no", "yes"],
		});
		expect(joined.rows).toEqual([
			{
				source: "history",
				kind: "exception-density",
				heldout: false,
				outcomes: { "yes/no": 1, "yes/yes": 1, "no/no": 1, "no/yes": 1, unresolved: 1 },
			},
		]);
	});

	test("retags held-out repositories when asked", async () => {
		const key = await keyFor(["p1"]);
		const votes = jury({ "p1-violation": ["yes", "yes", "yes"], "p1-clean": ["no", "no", "no"] });
		expect(joinJury(key, votes).contrasts[0]?.heldout).toBe(false);
		const held = joinJury(key, votes, new Set(["r"]));
		expect(held.contrasts[0]?.heldout).toBe(true);
		expect(held.rows[0]?.heldout).toBe(true);
	});

	test("needs three jurors and a label for every item", async () => {
		const key = await keyFor(["p1"]);
		const votes = jury({ "p1-violation": ["yes", "yes", "yes"], "p1-clean": ["no", "no", "no"] });
		expect(() => joinJury(key, { opus: votes.opus ?? {} })).toThrow(/exactly the three jurors/);
		expect(() => joinJury(key, { ...votes, extra: votes.opus ?? {} })).toThrow(/exactly/);
		const { haiku: _dropped, ...rest } = votes;
		expect(() => joinJury(key, { ...rest, mystery: votes.haiku ?? {} })).toThrow(/mystery/);
		expect(() => joinJury(key, { ...votes, sonnet: { "p1-violation": "yes" } } as Jury)).toThrow(
			/did not label p1-clean/,
		);
	});

	test("ignores a pair with only one side in the key", async () => {
		const key = (await keyFor(["p1"])).slice(0, 1);
		const joined = joinJury(key, jury({ "p1-violation": ["yes", "yes", "yes"] }));
		expect(joined.contrasts).toEqual([]);
	});
});
