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

	test("skips blank lines and reads a BOM, CRLF and quoted commas", () => {
		expect(parseCsv('\ufeffa,b\r\n\r\n"1,5",2\r\n')).toEqual([{ a: "1,5", b: "2" }]);
	});

	test("rejects a row whose field count differs from the header, naming the row", () => {
		expect(() => parseCsv("a,b\n1,2\n3\n")).toThrow("row 2: 1 fields but the header has 2");
		expect(() => parseCsv("a,b\n1,2,3\n")).toThrow("row 1");
	});

	test("rejects an unterminated quote, naming the row", () => {
		expect(() => parseCsv('a,b\n1,2\n3,"oops\n')).toThrow(/row 2: unterminated/);
		expect(() => parseCsv('a,b\n"x"y,2\n')).toThrow(/row 1: unterminated/);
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

describe("readActRef on the real ActRef CSV", () => {
	const url = (h: string) => `https://github.com/psf/black/commit/${h}`;
	const csv = [
		"sha,refactoring_type,url,match_type",
		`${H1},Extract Method,${url(H1)},TP`,
		`${H1},Rename Method,${url(H1)},FN`,
		`${H1},Move Class,${url(H1)},FP`,
		`${H2},Inline Method,${url("c".repeat(40))},TP`,
		`${"d".repeat(40)},Extract Method,https://github.com/pallets/click/commit/${"d".repeat(40)},FP`,
		"",
	].join("\n");

	test("keeps only TP and FN rows as labels, one entry per commit", () => {
		const out = readActRef(csv, "actref.csv");
		expect(out.rejected).toEqual([]);
		expect(out.ignored).toBe(2);
		expect(out.entries.map((e) => [e.id, e.hash, e.labels])).toEqual([
			["psf-black", H1, ["Extract Method", "Rename Method"]],
			["psf-black", H2, ["Inline Method"]],
		]);
	});

	test("takes the repository from the commit URL and the commit from sha", () => {
		const out = readActRef(csv, "actref.csv");
		expect(out.entries[1]?.remote).toBe("https://github.com/psf/black.git");
		expect(out.entries[1]?.hash).toBe(H2);
	});

	test("accepts a commit URL as a repository", () => {
		expect(toRemote(`https://github.com/psf/black/commit/${H1}`)).toBe(
			"https://github.com/psf/black.git",
		);
	});
});

describe("readActRef validates the real CSV loudly", () => {
	const url = (h: string) => `https://github.com/psf/black/commit/${h}`;
	const head = "sha,refactoring_type,url,match_type";

	test("throws on a match_type outside TP, FN and FP, naming the row", () => {
		const csv = [head, `${H1},Extract Method,${url(H1)},TP`, `${H2},Move Class,${url(H2)},XX`].join(
			"\n",
		);
		expect(() => readActRef(csv, "a.csv")).toThrow(/row 2: match_type "XX"/);
		expect(() => readActRef(csv.replace("XX", ""), "a.csv")).toThrow(/row 2/);
		const json = JSON.stringify([{ repo: "psf/black", commit: H1, match_type: "maybe" }]);
		expect(() => readActRef(json, "a.json")).toThrow(/row 1/);
	});

	test("counts FP as ignored without error", () => {
		const out = readActRef([head, `${H1},Move Class,${url(H1)},fp`].join("\n"), "a.csv");
		expect([out.ignored, out.entries.length]).toEqual([1, 0]);
	});

	test("accepts a sha that differs from its URL hash, counts it, and uses the sha", () => {
		const csv = [head, `${H1},A,${url(H2)},TP`, `${H2},B,${url(H2)},TP`].join("\n");
		const out = readActRef(csv, "a.csv");
		expect(out.shaMismatch).toBe(1);
		expect(out.entries.map((e) => e.hash)).toEqual([H1, H2]);
	});

	test("keeps working with a BOM, CRLF, quoted commas and duplicate shas", () => {
		const csv = `\ufeff${[head, `${H1},"A, B",${url(H1)},TP`, `${H1},C,${url(H1)},FN`, ""].join("\r\n")}`;
		const out = readActRef(csv, "a.csv");
		expect(out.entries.map((e) => [e.hash, e.labels])).toEqual([[H1, ["A", "B", "C"]]]);
		expect(out.shaMismatch).toBe(0);
	});
});
