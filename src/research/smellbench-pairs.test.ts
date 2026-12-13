import { afterEach, describe, expect, test } from "bun:test";
import {
	buildSmellPairs,
	diffVersions,
	fetchSmellBenchRows,
	SMELLBENCH_REVISION,
	truncateStudySource,
} from "./smellbench-pairs.ts";

describe("SmellBench pair preparation", () => {
	test("reconstructs before and after snippets from unified diff hunks", () => {
		const versions = diffVersions(`diff --git a/example.py b/example.py
--- a/example.py
+++ b/example.py
@@ -1,3 +1,3 @@
 keep = 1
-old = 2
+new = 3
 tail = 4`);

		expect(versions.before).toContain("# file: example.py\nkeep = 1\nold = 2\ntail = 4");
		expect(versions.after).toContain("# file: example.py\nkeep = 1\nnew = 3\ntail = 4");
	});

	test("builds opaque ids while preserving the injected direction outside model input", () => {
		const pairs = buildSmellPairs([
			{
				instance_id: "demo-smell-1",
				type: "deeply_inlined_method",
				project_name: "demo",
				smell_content: `diff --git a/a.py b/a.py
--- a/a.py
+++ b/a.py
@@ -1 +1 @@
-result = helper(value)
+result = first(second(third(value)))`,
			},
		]);

		expect(pairs).toHaveLength(1);
		expect(pairs[0]?.good.source).toContain("helper(value)");
		expect(pairs[0]?.bad.source).toContain("first(second(third(value)))");
		expect(pairs[0]?.good.id).not.toContain("good");
		expect(pairs[0]?.bad.id).not.toContain("bad");
	});

	test("bounds model input while retaining both ends of a long source", () => {
		const source = `start\n${"middle\n".repeat(4_000)}end`;
		const result = truncateStudySource(source);

		expect(result.truncated).toBe(true);
		expect(result.source.length).toBeLessThan(16_100);
		expect(result.source.startsWith("start")).toBe(true);
		expect(result.source.endsWith("end")).toBe(true);
	});
});

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

/** Replace the network boundary only; every request is recorded. */
function stubFetch(respond: (url: URL) => Response): URL[] {
	const seen: URL[] = [];
	globalThis.fetch = (async (input: string | URL | Request) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		seen.push(url);
		return respond(url);
	}) as typeof fetch;
	return seen;
}

describe("SmellBench download", () => {
	test("pages the pinned revision and unwraps each row", async () => {
		const seen = stubFetch((url) =>
			Response.json({ rows: [{ row: { instance_id: `i${url.searchParams.get("offset")}` } }] }),
		);
		const rows = await fetchSmellBenchRows();
		expect(rows).toEqual([{ instance_id: "i0" }, { instance_id: "i100" }]);
		expect(seen.map((u) => u.searchParams.get("revision"))).toEqual([
			SMELLBENCH_REVISION,
			SMELLBENCH_REVISION,
		]);
	});

	test("rejects an HTTP failure, a missing rows array and a malformed row", async () => {
		stubFetch(() => new Response("no", { status: 503 }));
		await expect(fetchSmellBenchRows()).rejects.toThrow("HTTP 503");
		stubFetch(() => Response.json({}));
		await expect(fetchSmellBenchRows()).rejects.toThrow("no rows");
		stubFetch(() => Response.json({ rows: [{ row: [] }] }));
		await expect(fetchSmellBenchRows()).rejects.toThrow("SmellBench row must be an object");
		stubFetch(() => Response.json([]));
		await expect(fetchSmellBenchRows()).rejects.toThrow("response must be an object");
	});

	test("refuses a row whose fields are not strings", () => {
		expect(() => buildSmellPairs([{ instance_id: 3 }])).toThrow("instance_id must be a string");
	});
});
