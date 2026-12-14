import { describe, expect, test } from "bun:test";
import {
	CHAIN,
	CLIENT,
	CONSOLIDATED,
	categorise,
	KLASS,
	newRepo,
	READER,
	READERS,
	REAL,
	REPEATED,
	USERS,
	WORK,
} from "./commit-fix.fixtures.ts";

const call = (i: number): string => `read_${i}(path)`;
const via = (): string => "_read(path)";

describe("deleting code is not fixing it", () => {
	test("deleting an unused pass-through chain is no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/c.py": CHAIN + WORK }, "init");
		const hash = await repo.commit({ "pkg/c.py": WORK.trimStart() }, "Remove unused code");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(result.deltas.flatMap((d) => d.notes).join("\n")).toContain("removal, not a design fix");
	});

	test("deleting 3 of 4 functions that share a handler is no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/h.py": REPEATED }, "init");
		const hash = await repo.commit({ "pkg/h.py": READER(0) }, "drop readers");
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});

	test("deleting 2 of 4 handler functions (the finding shrinks) is no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/h.py": REPEATED }, "init");
		const hash = await repo.commit({ "pkg/h.py": `${READER(0)}\n\n${READER(1)}` }, "drop readers");
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});

	test("deleting forwarders nothing calls is no-design-problem and not Inline Method", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": KLASS("Svc", 4) + REAL(2) }, "init");
		const hash = await repo.commit({ "pkg/s.py": KLASS("Svc", 1) + REAL(2) }, "drop forwarders");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(result.what).not.toContain("Inline Method");
	});

	test("deleting forwarders and their only callers together is no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": KLASS("Svc", 4) + REAL(2) + USERS("svc") }, "init");
		const hash = await repo.commit({ "pkg/s.py": KLASS("Svc", 1) + REAL(2) }, "drop both");
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});
});

describe("rewired callers are absorption", () => {
	test("collapsing a pass-through chain behind its caller is pass-through-variable", async () => {
		const entry = (name: string) => `\n\ndef run(cfg):\n    return ${name}(cfg, 1)\n`;
		const repo = await newRepo();
		await repo.commit({ "pkg/c.py": CHAIN + entry("top") + WORK }, "init");
		const lowOnly = CHAIN.slice(CHAIN.indexOf("def low"));
		const hash = await repo.commit(
			{ "pkg/c.py": lowOnly + entry("low") + WORK },
			"call the leaf directly",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("pass-through-variable");
	});

	test("replacing repeated-handler functions by calls of one helper is repeated-handler", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/h.py": REPEATED + READERS(call) }, "init");
		const helper = CONSOLIDATED.slice(0, CONSOLIDATED.indexOf("def read_0"));
		const hash = await repo.commit({ "pkg/h.py": helper + READERS(via) }, "one handler");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("repeated-handler");
	});

	test("only the forwarders whose callers were rewired count as removed", async () => {
		const repo = await newRepo();
		const user = (target: string) => `\n\ndef use(w, v):\n    return ${target}(v), w.m0(v)\n`;
		await repo.commit({ "pkg/w.py": KLASS("Wrap", 4) + user("w.m1") }, "init");
		const hash = await repo.commit({ "pkg/w.py": KLASS("Wrap", 1) + user("w.x.m1") }, "unwrap");
		expect(
			(await categorise(repo, hash)).deltas.find((d) => d.kind === "pass-through-method")?.removed,
		).toBe(1);
	});
});

describe("same-file Inline Class", () => {
	test("inlining a pass-through class into a class of the same file is pass-through-class", async () => {
		const client = (n: number) => `${CLIENT(n)}\nV = 1\n`;
		const repo = await newRepo();
		await repo.commit({ "pkg/app.py": `${KLASS("Wrap", 4)}\n\n${client(1)}` }, "init");
		const hash = await repo.commit({ "pkg/app.py": client(4) }, "inline the responder class");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("pass-through-class");
		expect(result.what).toContain("Inline Class");
	});

	test("renaming a class within its file is not Inline Class", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/app.py": `${KLASS("Wrap", 4)}\n\nV = 1\n` }, "init");
		const hash = await repo.commit({ "pkg/app.py": `${KLASS("Relay", 4)}\n\nV = 1\n` }, "rename");
		const result = await categorise(repo, hash);
		expect(result.what).not.toContain("Inline Class");
		expect(result.category).toBe("no-design-problem");
	});
});
