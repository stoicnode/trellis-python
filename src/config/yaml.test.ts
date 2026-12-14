import { describe, expect, test } from "bun:test";
import { parseYaml } from "./yaml.ts";

describe("parseYaml", () => {
	test("returns undefined for empty and comment-only documents", () => {
		expect(parseYaml("")).toBeUndefined();
		expect(parseYaml("  \n\n")).toBeUndefined();
		expect(parseYaml("# only a comment\n")).toBeUndefined();
	});

	test("parses mappings and keeps YAML 1.1 booleans as strings", () => {
		expect(parseYaml("a: 1\nb: yes\n")).toEqual({ a: 1, b: "yes" });
	});

	test("keeps merge keys and treats bare document markers as empty", () => {
		expect(parseYaml("base: &b {x: 1}\nuse:\n  <<: *b\n  y: 2\n")).toEqual({
			base: { x: 1 },
			use: { x: 1, y: 2 },
		});
		expect(parseYaml("---\n...\n")).toBeUndefined();
	});

	test("throws on malformed documents", () => {
		expect(() => parseYaml("a: [1, 2\n")).toThrow();
	});
});
