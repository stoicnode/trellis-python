import { describe, expect, test } from "bun:test";
import { triageRecordsIn } from "../research/aposd-triage.ts";
import { cleanupRoots, findings, kind, workspace } from "./aposd-fixtures.ts";

cleanupRoots();

const join = (lines: string[]): string => `${lines.join("\n")}\n`;

async function scan(files: Record<string, string>) {
	return triageRecordsIn(await workspace(files));
}

/** The shallow findings with their triage band and band ids. */
async function shallow(source: string) {
	return kind(await findings({ "t.py": source }), "aposd.shallow-module").map((f) => ({
		triage: f.facts?.triage,
		bands: f.facts?.triageBands,
	}));
}

describe("shallow triage", () => {
	test("routes thin uniform methods that hide little to a model (M1)", async () => {
		const source = join([
			"class Box:",
			"    def __init__(self, a):",
			"        self._a = a",
			"    def one(self):",
			"        return self._a + 1",
			"    def two(self):",
			"        return self._a + 2",
			"    def three(self):",
			"        return self._a + 3",
		]);
		expect(await shallow(source)).toEqual([{ triage: "needs-model", bands: ["M1"] }]);
	});

	test("routes two forwarders to a model (M2) and three to a flag (S1)", async () => {
		const method = (n: string) => [`    def ${n}(self, k):`, `        return self._i.${n}(k)`];
		const head = ["class W:", "    def __init__(self, i):", "        self._i = i"];
		const two = await shallow(join([...head, ...method("a"), ...method("b")]));
		expect(two).toEqual([{ triage: "needs-model", bands: expect.arrayContaining(["M2"]) }]);
		const three = await shallow(join([...head, ...method("a"), ...method("b"), ...method("c")]));
		expect(three).toEqual([{ triage: "flag", bands: ["S1"] }]);
	});

	const bridge = (head: string[], method: (n: string) => string[]) =>
		join(["class Bridge:", ...head, ...["a", "b", "c"].flatMap(method)]);
	const injected = ["    def __init__(self, client):", "        self._client = client"];
	/** Four plain statements around one held call: not thin, no branch. */
	const boilerplate = (call: (n: string) => string) => (n: string) => [
		`    def ${n}(self, x, y):`,
		"        request = {'x': x}",
		"        request['y'] = y",
		"        log = request",
		`        return ${call(n)}`,
	];

	test("routes quiet boilerplate that delegates to a held object (M3)", async () => {
		const source = bridge(
			injected,
			boilerplate((n) => `self._client.${n}(**request)`),
		);
		expect(await shallow(source)).toEqual([{ triage: "needs-model", bands: ["M3"] }]);
	});

	test("counts delegation through a subscript or a local alias of the held attribute", async () => {
		const sub = bridge(
			injected,
			boilerplate((n) => `self._client[x].${n}(**request)`),
		);
		expect(await shallow(sub)).toEqual([{ triage: "needs-model", bands: ["M3"] }]);
		const alias = (n: string) => [
			`    def ${n}(self, x, y):`,
			"        request = {'x': x}",
			"        client = self._client",
			`        return client.${n}(**request)`,
		];
		expect(await shallow(bridge(injected, alias))).toEqual([
			{ triage: "needs-model", bands: ["M3"] },
		]);
	});

	test("does not count imports, constructors, builtins or parameters as a held object", async () => {
		const free = bridge(
			["    def __init__(self, client):", "        self._client = client"],
			(n) => [
				`    def ${n}(self, x, y):`,
				"        request = {'x': x}",
				"        path = os.path.join(x, y)",
				`        return ValueError(str(path), json.dumps(request), y.${n}())`,
			],
		);
		expect(await shallow(free)).toEqual([]);
	});

	test("does not route delegating methods that branch (rest decisions above a third per method)", async () => {
		const branching = (n: string) => [
			`    def ${n}(self, x, y=None):`,
			"        if y is None:",
			"            y = []",
			"        request = {'x': x, 'y': y}",
			`        return self._client.${n}(**request)`,
		];
		expect(await shallow(bridge(injected, branching))).toEqual([]);
	});

	test("does not count calls on a container the class fills as delegation", async () => {
		const method = (n: string) => [
			`    def ${n}(self, x, y=None):`,
			"        if y is None:",
			"            y = []",
			"        request = {'x': x, 'y': y}",
			`        return self._items.get(request)`,
		];
		const source = join([
			"class Store:",
			"    def __init__(self):",
			"        self._items = {}",
			...["a", "b", "c"].flatMap(method),
		]);
		expect(await shallow(source)).toEqual([]);
	});

	test("exempts external bases, interface conformers and record classes with a reason", async () => {
		const thin = (n: string) => [`    def ${n}(self):`, `        return self._a + 1`];
		const external = join(["class E(Base):", ...["a", "b", "c"].flatMap(thin)]);
		const conformer = join([
			"class P(Protocol):",
			"    def a(self): ...",
			"    def b(self): ...",
			"class C:",
			"    def a(self):",
			"        return 1",
			"    def b(self):",
			"        return 2",
			"    def c(self):",
			"        return 3",
		]);
		const record = join(["@dataclass", "class R:", "    x: int", ...["a", "b", "c"].flatMap(thin)]);
		const records = (await scan({ "e.py": external, "c.py": conformer, "r.py": record })).shallow;
		const reasons = Object.fromEntries(records.map((r) => [r.className, r.triage.reason]));
		expect(reasons).toMatchObject({ E: "external-base", C: "interface-conformer" });
		expect(reasons.R).toBe("record");
		expect(records.every((r) => r.finding === null)).toBe(true);
	});

	test("carries the fact table, the priority and the whole small class as the packet span", async () => {
		const source = join([
			"class Box:",
			"    def __init__(self, a):",
			"        self._a = a",
			"    def one(self):",
			"        return self._a + 1",
			"    def two(self):",
			"        return self._a + 2",
			"    def three(self):",
			"        return self._a + 3",
		]);
		const [found] = kind(await findings({ "t.py": source }), "aposd.shallow-module");
		expect(found?.facts).toMatchObject({
			triagePriority: 3,
			shallowFacts: { publicMethods: 3, thinMethods: 3, thinShare: 1, passThroughMethods: 0 },
			packetSpans: [{ startLine: 1, endLine: 9 }],
		});
	});

	test("sends the header, __init__ and the largest real methods of a class too big for a packet", async () => {
		const body = (n: string, lines: number) => [
			`    def ${n}(self, x):`,
			...Array.from(
				{ length: lines },
				(_, i) => `        value_${i} = x + ${i} + len("${"y".repeat(60)}")`,
			),
			`        return self._client.${n}(x)`,
		];
		const source = join([
			"class Big:",
			"    def __init__(self, client):",
			"        self._client = client",
			...["a", "b", "c", "d"].flatMap((n, i) => body(n, 25 + i)),
		]);
		const [found] = kind(await findings({ "t.py": source }), "aposd.shallow-module");
		expect(found?.facts?.triageBands).toEqual(["M3"]);
		const spans = found?.facts?.packetSpans as { startLine: number; endLine: number }[];
		expect(spans).toHaveLength(4);
		expect(spans[0]).toEqual({ startLine: 1, endLine: 3 });
		// the three largest methods (d, c, b), not the smallest (a), in source order
		expect(spans.slice(1).map((span) => span.endLine - span.startLine)).toEqual([27, 28, 29]);
	});

	test("puts the header, __init__ and the largest methods in a class whose first member is not __init__", async () => {
		const body = (n: string, lines: number) => [
			`    def ${n}(self, x):`,
			...Array.from(
				{ length: lines },
				(_, i) => `        value_${i} = x + ${i} + len("${"y".repeat(60)}")`,
			),
			`        return self._client.${n}(x)`,
		];
		const source = join([
			"class Big:",
			"    LIMIT = 3",
			...body("first", 30),
			"    def __init__(self, client):",
			"        self._client = client",
			...["b", "c", "d"].flatMap((n, i) => body(n, 20 + i)),
		]);
		const [found] = kind(await findings({ "t.py": source }), "aposd.shallow-module");
		const spans = found?.facts?.packetSpans as { startLine: number; endLine: number }[];
		// header (class line to before the first method), __init__, then the largest real methods
		expect(spans[0]).toEqual({ startLine: 1, endLine: 2 });
		expect(spans).toHaveLength(4);
		expect(spans.map((span) => span.startLine)).toEqual(
			[...spans.map((span) => span.startLine)].sort((a, b) => a - b),
		);
		expect(found?.facts?.packetPartial).toEqual({ shown: 2, total: 4, unit: "public methods" });
	});
});
