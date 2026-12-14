import { describe, expect, test } from "bun:test";
import type { CommitInput } from "./commit-fix-types.ts";
import { whatLabels } from "./commit-fix-what.ts";

const input = (parent: string, child: string): CommitInput => ({
	repository: "r",
	hash: "a".repeat(40),
	subject: "s",
	parent: new Map([["pkg/m.py", parent]]),
	child: new Map([["pkg/m.py", child]]),
	renames: new Map(),
});

const CLASSES = (aInit: string, bInit: string): string => `class A:
    def __init__(self${aInit}):
        self.a = 1

class B:
    def __init__(self${bInit}):
        self.b = 1
`;

describe("Remove Parameter", () => {
	test("two __init__s of different arity with no signature change carry no label", () => {
		const parent = CLASSES(", x, y", ", x");
		expect(whatLabels(input(parent, `${parent}\nV = 1\n`))).not.toContain("Remove Parameter");
	});

	test("a parameter dropped from the same def is labelled", () => {
		const labels = whatLabels(input(CLASSES(", x, y", ", x"), CLASSES(", x", ", x")));
		expect(labels).toContain("Remove Parameter");
	});

	test("only adding parameters is not Remove Parameter", () => {
		const labels = whatLabels(input(CLASSES(", x", ", x"), CLASSES(", x, y", ", x, z")));
		expect(labels).not.toContain("Remove Parameter");
	});
});

const FORWARDER = `class S:
    def __init__(self, x):
        self.x = x

    def m1(self, v):
        return self.x.m1(v)
`;

describe("Inline Method", () => {
	test("a forwarder with no callers deleted is not Inline Method (its own body is not a call)", () => {
		const labels = whatLabels(
			input(
				`${FORWARDER}\nV = 1\n`,
				"class S:\n    def __init__(self, x):\n        self.x = x\n\nV = 1\n",
			),
		);
		expect(labels).not.toContain("Inline Method");
	});

	test("a forwarder whose caller now calls the delegate is Inline Method", () => {
		const use = (target: string) => `\n\ndef use(s, v):\n    return ${target}(v)\n`;
		const labels = whatLabels(
			input(
				FORWARDER + use("s.m1"),
				`class S:\n    def __init__(self, x):\n        self.x = x\n${use("s.x.m1")}`,
			),
		);
		expect(labels).toContain("Inline Method");
	});
});
