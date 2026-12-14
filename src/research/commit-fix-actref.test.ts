import { describe, expect, test } from "bun:test";
import { parseCsv, readActRef, toRemote } from "./commit-fix-actref.ts";

const H1 = "a".repeat(40);
const H2 = "b".repeat(40);

describe("toRemote", () => {
	test("accepts owner/name and github URLs, with or without .git", () => {
		const want = "https://github.com/psf/black.git";
		expect(toRemote("psf/black")).toBe(want);
		expect(toRemote("https://github.com/psf/black")).toBe(want);
		expect(toRemote("https://github.com/psf/black.git/")).toBe(want);
	});

	test("rejects non-https remotes and shell-shaped input", () => {
		expect(toRemote("git@github.com:psf/black.git")).toBeNull();
		expect(toRemote("ext::sh -c touch /tmp/x")).toBeNull();
		expect(toRemote("file:///etc/passwd")).toBeNull();
	});
});

describe("parseCsv", () => {
	test("reads quotes, doubled quotes and embedded newlines", () => {
		const rows = parseCsv('a,b\n"x, y","say ""hi"""\n"two\nlines",z\n');
		expect(rows).toEqual([
			{ a: "x, y", b: 'say "hi"' },
			{ a: "two\nlines", b: "z" },
		]);
	});

	test("skips blank lines and pads short rows", () => {
		expect(parseCsv("a,b\n\n1\n")).toEqual([{ a: "1", b: "" }]);
	});
});

describe("readActRef", () => {
	test("reads a JSON array with flexible column names and list or string labels", () => {
		const text = JSON.stringify([
			{
				Repo_URL: "psf/black",
				"Commit Hash": H1,
				"Refactoring Types": "Inline Method; Move Class",
			},
			{
				repository: "pallets/click",
				SHA: H2.toUpperCase(),
				labels: ["Rename Method", { type: "Extract Method" }],
			},
		]);
		const out = readActRef(text, "x.json");
		expect(out.rejected).toEqual([]);
		expect(out.entries.map((e) => [e.id, e.hash, e.labels])).toEqual([
			["psf-black", H1, ["Inline Method", "Move Class"]],
			["pallets-click", H2, ["Rename Method", "Extract Method"]],
		]);
	});

	test("reads an object holding the rows, JSON Lines and CSV", () => {
		const row = { repo: "psf/black", commit: H1 };
		expect(readActRef(JSON.stringify({ commits: [row] }), "x.json").entries).toHaveLength(1);
		expect(
			readActRef(`${JSON.stringify(row)}\n${JSON.stringify({ ...row, commit: H2 })}\n`, "x.jsonl")
				.entries,
		).toHaveLength(2);
		const csv = `repository,commit_hash,refactoring_type\npsf/black,${H1},"Inline Method,Move Class"\n`;
		expect(readActRef(csv, "x.csv").entries[0]?.labels).toEqual(["Inline Method", "Move Class"]);
	});

	test("rejects bad rows with a reason and drops duplicates", () => {
		const out = readActRef(
			JSON.stringify([
				{ repo: "psf/black", commit: "not-a-hash" },
				{ repo: "git@evil.com:x/y.git", commit: H1 },
				{ repo: "psf/black" },
				{ repo: "psf/black", commit: H1 },
				{ repo: "psf/black", commit: H1 },
			]),
			"x.json",
		);
		expect(out.entries).toHaveLength(1);
		expect(out.rejected.map((r) => r.row)).toEqual([1, 2, 3]);
		expect(out.rejected[0]?.reason).toContain("not allowed");
	});
});
