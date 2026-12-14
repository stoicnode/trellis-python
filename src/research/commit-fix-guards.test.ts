import { describe, expect, test } from "bun:test";
import { categorise, newRepo } from "./commit-fix.fixtures.ts";
import { CACHE_CLASS, CACHE_PUBLIC } from "./commit-fix-rules.fixtures.ts";

const notes = (r: Awaited<ReturnType<typeof categorise>>): string =>
	r.deltas.flatMap((d) => d.notes).join("\n");

const shallow = (r: Awaited<ReturnType<typeof categorise>>) =>
	r.deltas.find((d) => d.kind === "shallow-module");

/** The cache code of CACHE_CLASS as plain module functions (the same normalised lines). */
const HELPERS = `

def fill(self, key):
    found = self.db.get(key)
    if found is None:
        return None
    self._cache[key] = found
    return found


def lookup(self, key):
    if key in self._cache:
        return self._cache[key]
    hit = fill(self, key)
    if hit is None:
        self._cache[key] = None
    return hit


def evict(self):
    for key in list(self._cache):
        if self._cache[key] is None:
            del self._cache[key]
    return len(self._cache)
`;

describe("added behaviour that already existed elsewhere", () => {
	test("rejects cache code copied from a touched file that still holds it", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": CACHE_CLASS(false), "pkg/c.py": `V = 1${HELPERS}` }, "init");
		const hash = await repo.commit(
			{ "pkg/s.py": CACHE_PUBLIC, "pkg/c.py": `V = 2${HELPERS}` },
			"copy the cache into Store",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(notes(result)).toContain("added behaviour, not depth");
	});

	test("accepts that code moved out of the touched file", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": CACHE_CLASS(false), "pkg/c.py": `V = 1${HELPERS}` }, "init");
		const hash = await repo.commit(
			{ "pkg/s.py": CACHE_PUBLIC, "pkg/c.py": "V = 2\n" },
			"move the cache into Store",
		);
		expect(notes(await categorise(repo, hash))).not.toContain("added behaviour, not depth");
	});
});

describe("pulling complexity down behind the interface", () => {
	test("accepts a private helper that makes a forwarder real", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": CACHE_CLASS(false) }, "init");
		const hash = await repo.commit({ "pkg/s.py": CACHE_CLASS(true) }, "cache lookups privately");
		const result = await categorise(repo, hash);
		expect(notes(result)).not.toContain("added behaviour, not depth");
		expect(shallow(result)?.removed).toBeGreaterThan(0);
	});

	test("blocks the same caching through public methods as added behaviour", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": CACHE_CLASS(false) }, "init");
		const hash = await repo.commit({ "pkg/s.py": CACHE_PUBLIC }, "cache lookups publicly");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(notes(result)).toContain("added behaviour, not depth");
	});
});
