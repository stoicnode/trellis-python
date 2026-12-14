import { describe, expect, test } from "bun:test";
import {
	CLIENT,
	CLIENT_BEFORE,
	categorise,
	KLASS,
	newRepo,
	REPEATED,
} from "./commit-fix.fixtures.ts";
import {
	APP,
	BARE_LOADERS,
	CACHE_CLASS,
	CACHE_PUBLIC,
	CHAIN_OF,
	COMMENTED_READER,
	CORE,
	DEEP_CLASS,
	SUPER_BASE,
	SUPER_CHILD,
	SUPER_USE,
} from "./commit-fix-rules.fixtures.ts";

const notes = (r: Awaited<ReturnType<typeof categorise>>): string =>
	r.deltas.flatMap((d) => d.notes).join("\n");

describe("commented-out code is a removal", () => {
	test("judges commenting out the repeated handlers no-design-problem, not repeated-handler", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/h.py": REPEATED }, "init");
		const after = Array.from({ length: 4 }, (_, i) => COMMENTED_READER(i)).join("\n\n");
		const result = await categorise(repo, await repo.commit({ "pkg/h.py": after }, "disable"));
		expect(result.category).toBe("no-design-problem");
		expect(notes(result)).toContain("commented out");
	});

	test("judges commenting out forwarders whose callers remain no-design-problem", async () => {
		const repo = await newRepo();
		const forwarders = ["m0", "m1", "m2", "m3"]
			.map((m) => `    def ${m}(self, v):\n        return self.x.${m}(v)\n`)
			.join("\n");
		const head = "class Wrap:\n    def __init__(self, x):\n        self.x = x\n\n";
		const users = "\n\ndef use(svc, v):\n    return svc.m0(v), svc.m1(v), svc.m2(v), svc.m3(v)\n";
		await repo.commit({ "pkg/s.py": head + forwarders + users }, "init");
		const off = forwarders.replace(/^ +(?=\S)/gm, "    # ");
		const hash = await repo.commit({ "pkg/s.py": head + off + users }, "disable forwarders");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(notes(result)).toContain("commented out");
	});

	test("keeps pass-through-class for an inlined class that leaves a commented copy behind", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/app.py": `${KLASS("Wrap", 4)}\n\n${CLIENT_BEFORE}` }, "init");
		const copy = KLASS("Wrap", 4)
			.split("\n")
			.map((l) => (l === "" ? l : `# ${l}`))
			.join("\n");
		const hash = await repo.commit(
			{ "pkg/app.py": `${copy}\n\n${CLIENT(4)}` },
			"Inline Wrap into Client, keep the old text as a comment",
		);
		expect((await categorise(repo, hash)).category).toBe("pass-through-class");
	});

	test("judges commenting out a pass-through chain no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/c.py": CHAIN_OF("top", "mid", "low"), "pkg/app.py": APP("top") },
			"init",
		);
		const commented = CHAIN_OF("top", "mid", "low")
			.split("\n")
			.map((l) => (l === "" ? l : `# ${l}`))
			.join("\n");
		const hash = await repo.commit({ "pkg/c.py": `${commented}\n\nV = 1\n` }, "disable chain");
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});
});

describe("renaming a callee does not hide a finding", () => {
	test("leaves the finding in place when every function of a forwarded chain is renamed", async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/c.py": CHAIN_OF("top", "mid", "low"), "pkg/app.py": APP("top") },
			"init",
		);
		const hash = await repo.commit(
			{ "pkg/c.py": CHAIN_OF("begin", "relay", "fetch"), "pkg/app.py": APP("begin") },
			"rename the chain",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		const variable = result.deltas.find((d) => d.kind === "pass-through-variable");
		expect([variable?.removed, variable?.added]).toEqual([0, 0]);
	});

	test("counts a chain that really loses its forwarded parameter as fixed", async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/c.py": CHAIN_OF("top", "mid", "low"), "pkg/app.py": APP("top") },
			"init",
		);
		const direct = "def top(cfg, v):\n    return cfg.get(v)\n";
		const hash = await repo.commit({ "pkg/c.py": direct }, "read the value at the top");
		const result = await categorise(repo, hash);
		expect(result.deltas.find((d) => d.kind === "pass-through-variable")?.verdict).toBe("fixed");
	});
});

describe("added code is not a deeper module", () => {
	test("judges caching added through public methods no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": CACHE_CLASS(false) }, "init");
		const hash = await repo.commit({ "pkg/s.py": CACHE_PUBLIC }, "cache lookups");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(notes(result)).toContain("added behaviour, not depth");
	});

	test("counts a shrunken interface of a shallow class as shallow-module", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/s.py": DEEP_CLASS(4) }, "init");
		const hash = await repo.commit({ "pkg/s.py": DEEP_CLASS(1) }, "narrow the interface");
		const result = await categorise(repo, hash);
		expect(result.deltas.find((d) => d.kind === "shallow-module")?.verdict).not.toBe("none");
	});

	test("rejects non-handler code added to a handler-heavy module as an exception-density fix", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/m.py": BARE_LOADERS(4) }, "init");
		const hash = await repo.commit(
			{ "pkg/m.py": BARE_LOADERS(4) + CORE + CORE.replace(/compute|summarise/g, (m) => `${m}_2`) },
			"feature",
		);
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});
});

describe("removals with no consolidating code", () => {
	test("judges deleting bare-except lazy loaders in a port no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/m.py": BARE_LOADERS(4) + CORE }, "init");
		const hash = await repo.commit({ "pkg/m.py": CORE.trimStart() }, "port without the loaders");
		const result = await categorise(repo, hash);
		expect(result.category).toBe("no-design-problem");
		expect(notes(result)).toContain("removal, not a design fix");
	});

	test("judges deleting the loaders and their only caller together no-design-problem", async () => {
		const repo = await newRepo();
		await repo.commit({ "pkg/m.py": `${BARE_LOADERS(4)}${CORE}\nVAL = _load_0()\n` }, "init");
		const hash = await repo.commit({ "pkg/m.py": CORE.trimStart() }, "drop both");
		expect((await categorise(repo, hash)).category).toBe("no-design-problem");
	});

	test("keeps an exception-density fix when one consolidated helper replaces the loaders", async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/m.py": `${BARE_LOADERS(4)}${CORE}\nVAL = [_load_0(), _load_1()]\n` },
			"init",
		);
		const helper = `def _load(name):\n    try:\n        return __import__(name)\n    except ImportError:\n        return None\n`;
		const hash = await repo.commit(
			{ "pkg/m.py": `${helper}\n${CORE}\nVAL = [_load("a"), _load("b")]\n` },
			"one loader",
		);
		const result = await categorise(repo, hash);
		expect(["exception-density", "repeated-handler"]).toContain(result.category);
	});
});

describe("the one verified hit stays a hit", () => {
	test("labels removing a method that only calls super() as pass-through-method", async () => {
		const repo = await newRepo();
		await repo.commit(
			{ "pkg/base.py": SUPER_BASE, "pkg/n.py": SUPER_CHILD(true) + SUPER_USE },
			"init",
		);
		const hash = await repo.commit(
			{ "pkg/n.py": SUPER_CHILD(false) + SUPER_USE },
			"drop the super() method",
		);
		const result = await categorise(repo, hash);
		expect(result.category).toBe("pass-through-method");
	});
});
