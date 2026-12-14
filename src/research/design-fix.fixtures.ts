/** Shared fixtures of the design-fix tests: temp trees, class and handler sources, one-unit runs. */
import { afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { triageRecordsIn } from "./aposd-triage.ts";
import { categoriseDesignFix, type DesignFix } from "./design-fix.ts";
import type { UnitKind } from "./survival.ts";
import { readPyTree } from "./survival-run.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export async function side(files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "design-fix-"));
	roots.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return { tree: await readPyTree(root), scan: await triageRecordsIn(root) };
}

export const FORWARDER = `class Wrap:
    def __init__(self, x):
        self.x = x

    def a(self, v):
        return self.x.a(v)

    def b(self, v):
        return self.x.b(v)

    def c(self, v):
        return self.x.c(v)

    def d(self, v):
        return self.x.d(v)
`;

export const DEEP = `class Wrap:
    def __init__(self, x):
        self.x = x
        self.cache = {}

    def a(self, v):
        if v in self.cache:
            return self.cache[v]
        out = self._load(v)
        self.cache[v] = out
        return out

    def _load(self, v):
        total = 0
        for item in self.x.items(v):
            if item.ok:
                total += item.size
            else:
                total -= 1
        return total

    def b(self, v):
        rows = []
        for item in self.x.items(v):
            if item.ok:
                rows.append(item.name)
        return sorted(rows)
`;

export const MIDDLE = `class Wrap:
    def __init__(self, x):
        self.x = x
        self.cache = {}

    def a(self, v):
        if v in self.cache:
            return self.cache[v]
        out = self.x.items(v)
        self.cache[v] = out
        return out

    def b(self, v):
        return sorted(self.x.items(v))
`;

export const reader = (i: number): string => `def read_${i}(path):
    try:
        with open(path) as handle:
            return handle.read()
    except OSError:
        return None
`;

export const forwarders = (n: number, name = "Wrap"): string => `class ${name}:
    def __init__(self, x):
        self.x = x
${Array.from({ length: n }, (_, i) => `\n    def m${i}(self, v):\n        return self.x.m${i}(v)\n`).join("")}`;

export const realMethods = (k: number): string =>
	Array.from(
		{ length: k },
		(_, j) => `
    def real${j}(self, v):
        out = []
        for i in self.x.items(v):
            if i.ok:
                out.append(i)
        return out
`,
	).join("");

/** The same forwarders with every call wrapped over three lines. */
export const wrapped = (n: number): string =>
	forwarders(n).replace(
		/return self\.x\.(m\d+)\(v\)/g,
		"return self.x.$1(\n            v,\n        )",
	);

export const plainFunction = (i: number): string => `def calc_${i}(path):
    total = 0
    for item in path:
        total += item
    value = total
    return value
`;

export const mixed = (h: number, p: number): string =>
	[
		...Array.from({ length: h }, (_, i) => reader(i)),
		...Array.from({ length: p }, (_, i) => plainFunction(i)),
	].join("\n\n");

export const handlers = (n: number): string =>
	Array.from({ length: n }, (_, i) => reader(i)).join("\n\n");

export const PLAIN = `def read(path):
    with open(path) as handle:
        return handle.read()

${Array.from({ length: 8 }, (_, i) => `def use_${i}(path):\n    return read(path).strip() + "${i}"`).join("\n\n")}

def safe(path):
    try:
        return read(path)
    except OSError:
        return None
`;

export async function run(
	kind: UnitKind,
	owner: string,
	pin: Record<string, string>,
	latest: Record<string, string>,
	renames: ReadonlyMap<string, string> = new Map(),
	path = owner === "module" ? "m.py" : "w.py",
): Promise<DesignFix> {
	const before = await side(pin);
	const after = await side(latest);
	return categoriseDesignFix({
		unit: { repository: "r", kind, path, owner },
		pin: before.tree,
		latest: after.tree,
		pinScan: before.scan,
		latestScan: after.scan,
		renames,
	});
}

export const shallow = (pin: string, latest: Record<string, string>) =>
	run("shallow-module", "Wrap", { "w.py": pin }, latest);
export const density = (
	pin: string,
	latest: Record<string, string>,
	renames?: Map<string, string>,
) => run("exception-density", "module", { "m.py": pin }, latest, renames);
