import { describe, expect, test } from "bun:test";
import { categorise, newRepo } from "./commit-fix.fixtures.ts";

const REAL = `    def total(self, items):
        out = 0
        for item in items:
            if item.ok:
                out += self.x.price(item) * item.count
        return out

`;

const fwd = (name: string, target: string): string =>
	`    def ${name}(self, v):\n        return self.${target}.${name}(v)\n`;

const SVC = (names: string[]): string =>
	`class Svc:\n    def __init__(self, x):\n        self.x = x\n\n${REAL}${names.map((n) => fwd(n, "x")).join("\n")}`;

const OTHER = (name: string, target = "y"): string =>
	`class Other:\n    def __init__(self, y):\n        self.y = y\n        self.x = y\n\n${fwd(name, target)}`;

const SVC_DIRECT = `class Svc:\n    def __init__(self, x):\n        self.x = x\n\n${REAL}`;

const pass = (r: Awaited<ReturnType<typeof categorise>>) =>
	r.deltas.find((d) => d.kind === "pass-through-method");

describe("pairing of forwarders across a commit", () => {
	test("judges dead forwarders deleted beside an unrelated rename no-design-problem", async () => {
		const repo = await newRepo();
		const users = "\n\ndef use(o, v):\n    return o.q1(v)\n";
		await repo.commit(
			{ "pkg/s.py": `${SVC(["m1", "m2", "m3"])}\n\n${OTHER("q1")}${users}` },
			"init",
		);
		const hash = await repo.commit(
			{ "pkg/s.py": `${SVC_DIRECT}\n\n${OTHER("q2")}${users.replace("q1", "q2")}` },
			"drop dead forwarders and rename q1",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(pass(result)?.removed).toBe(0);
	});

	test("credits inlined live forwarders in full beside an unrelated rename", async () => {
		const repo = await newRepo();
		const users = "\n\ndef use(s, o, v):\n    return s.m1(v), s.m2(v), s.m3(v), o.q1(v)\n";
		await repo.commit(
			{ "pkg/s.py": `${SVC(["m1", "m2", "m3"])}\n\n${OTHER("q1")}${users}` },
			"init",
		);
		const after = users.replace(/s\.m(\d)\(v\)/g, "s.x.m$1(v)").replace("o.q1", "o.q2");
		const hash = await repo.commit(
			{ "pkg/s.py": `${SVC_DIRECT}\n\n${OTHER("q2")}${after}` },
			"inline forwarders, rename q1",
		);
		const result = await categorise(repo, hash);
		expect(pass(result)?.removed).toBe(3);
		expect(result.category).toBe("pass-through-method");
	});

	test("treats a renamed forwarder as the same finding, not a fix", async () => {
		const repo = await newRepo();
		const users = "\n\ndef use(o, v):\n    return o.q1(v)\n";
		await repo.commit({ "pkg/s.py": OTHER("q1", "y") + users }, "init");
		const hash = await repo.commit(
			{ "pkg/s.py": OTHER("q2", "y") + users.replace("q1", "q2") },
			"rename",
		);
		expect(pass(await categorise(repo, hash))?.removed).toBe(0);
	});

	test("pairs a renamed forwarder by its callers, not by order, within one class and receiver", async () => {
		const repo = await newRepo();
		const users = (n: string) => `\n\ndef use(s, v):\n    return s.${n}(v)\n`;
		await repo.commit({ "pkg/s.py": SVC(["m1", "m2", "m3"]) + users("m3") }, "init");
		const hash = await repo.commit(
			{ "pkg/s.py": SVC(["m4"]) + users("m4") },
			"drop dead m1 and m2, rename m3",
		);
		const result = await categorise(repo, hash);
		expect(pass(result)?.removed).toBe(0);
		expect(pass(result)?.added).toBe(0);
	});
});
