import { describe, expect, test } from "bun:test";
import { triageRecordsIn } from "../research/aposd-triage.ts";
import { type DensityFacts, type DensityInput, densityTriage } from "./aposd-density-triage.ts";
import { cleanupRoots, findings, kind, workspace } from "./aposd-fixtures.ts";

cleanupRoots();

const join = (lines: string[]): string => `${lines.join("\n")}\n`;

async function scan(files: Record<string, string>) {
	return triageRecordsIn(await workspace(files));
}

/** A fact table with every count zero except the overrides. */
const scanFacts = (over: Partial<DensityFacts>): DensityFacts => ({
	handlers: 0,
	tryBlocks: 0,
	importTimeTries: 0,
	tryLineShare: 0,
	defaultHandlers: 0,
	defaultShare: 0,
	silentBroadHandlers: 0,
	broadHandlers: 0,
	reraisingHandlers: 0,
	bareReraiseHandlers: 0,
	translationHandlers: 0,
	translationTargets: 0,
	handlerFunctions: 0,
	maxHandlersPerFunction: 0,
	suppressSites: 0,
	broadSuppressSites: 0,
	blanketSites: 0,
	avoidable: 0,
	avoidableWide: 0,
	localExceptionClasses: 0,
	raisingFunctions: 0,
	raisingShare: 0,
	raiseSites: 0,
	raiseDensity: 0,
	...over,
});

describe("exception-density triage", () => {
	const guarded = (name: string, body = "return None", type = "KeyError") => [
		`def ${name}(x):`,
		"    try:",
		"        return load(x)",
		`    except ${type}:`,
		`        ${body}`,
	];

	async function density(files: Record<string, string>) {
		return (await scan(files)).density.map((r) => ({
			band: r.triage.band,
			bands: r.triage.bands,
			reason: r.triage.reason,
		}));
	}

	test("routes two silent broad handlers to a model as a near miss (N2)", async () => {
		const partial = (n: string) => [
			`def ${n}(x):`,
			"    setup(x)",
			"    try:",
			"        return load(x)",
			"    except Exception:",
			"        pass",
		];
		const source = join([...partial("a"), ...partial("b")]);
		expect(await density({ "d.py": source })).toEqual([
			{ band: "needs-model", bands: ["N2"], reason: null },
		]);
	});

	test("flags whole-function blanket handling only from three sites (R1)", async () => {
		const sites = (n: number) =>
			join(Array.from({ length: n }, (_, i) => guarded(`f${i}`, "pass", "Exception")).flat());
		const two = await density({ "d.py": sites(2) });
		expect(two[0]).toMatchObject({ band: "needs-model", bands: ["N1", "N2"] });
		const three = await density({ "d.py": sites(3) });
		expect(three[0]).toMatchObject({ band: "flag", bands: ["R1"] });
	});

	test("routes a module that raises its own exception classes in many functions (N3)", async () => {
		const raising = (n: string) => [
			`def ${n}(x):`,
			"    if not x:",
			"        raise AError()",
			"    return x",
		];
		const source = join([
			"class AError(Exception):",
			"    pass",
			"class BError(Exception):",
			"    pass",
			...["a", "b", "c"].flatMap(raising),
		]);
		expect(await density({ "d.py": source })).toEqual([
			{ band: "needs-model", bands: ["N3"], reason: null },
		]);
	});

	test("routes dense validation raising to a model (N4) and exempts a few raises", async () => {
		const check = (n: string) => [
			`def ${n}(x):`,
			...[1, 2].flatMap((i) => [`    if x == ${i}:`, "        raise ValueError(x)"]),
		];
		const dense = join(["a", "b", "c"].flatMap(check));
		expect(await density({ "d.py": dense })).toEqual([
			{ band: "needs-model", bands: ["N4"], reason: null },
		]);
		const few = join(check("a"));
		expect(await density({ "d.py": few })).toEqual([
			{ band: "exempt", bands: [], reason: "no-handling" },
		]);
	});

	test("exempts import-time tries, declarations, aggregation points and cleanup with a reason", async () => {
		const importTime = join(["try:", "    import fast", "except ImportError:", "    fast = None"]);
		const declarations = join(["class AError(Exception):", "    pass"]);
		const aggregation = join([
			"def main(argv):",
			"    try:",
			"        run(argv)",
			"    except KeyError as e:",
			"        return fail(e)",
			"    except OSError as e:",
			"        return fail(e)",
		]);
		const cleanup = join(guarded("a", "undo()\n        raise", "OSError"));
		const reasons = await Promise.all(
			[importTime, declarations, aggregation, cleanup].map(
				async (source) => (await density({ "d.py": source }))[0]?.reason,
			),
		);
		expect(reasons).toEqual([
			"import-time-only",
			"declarations-only",
			"single-aggregation",
			"single-aggregation",
		]);
	});

	test("exempts cleanup handlers spread over several functions and boundary collapse", async () => {
		const cleanup = join([
			...guarded("a", "undo()\n        raise", "OSError"),
			...guarded("b", "undo()\n        raise", "OSError"),
		]);
		expect((await density({ "d.py": cleanup }))[0]?.reason).toBe("cleanup-only");
		const collapse = join([
			"class WrapError(Exception):",
			"    pass",
			...guarded("a", "raise WrapError()", "OSError"),
			...guarded("b", "raise WrapError()", "KeyError"),
		]);
		expect((await density({ "d.py": collapse }))[0]?.reason).toBe("boundary-collapse");
	});

	test("never triages test sources and records the fact table on findings", async () => {
		const source = join([
			...guarded("a", "pass", "Exception"),
			...guarded("b", "pass", "Exception"),
		]);
		const all = await findings({ "test_d.py": source, "d.py": source });
		const found = kind(all, "aposd.exception-density");
		expect(found).toHaveLength(1);
		expect(found[0]?.facts).toMatchObject({
			triage: "needs-model",
			triageBands: ["N1", "N2"],
			triagePriority: 2,
			densityFacts: { handlers: 2, silentBroadHandlers: 2, handlerFunctions: 2 },
			packetSpans: [
				{ startLine: 1, endLine: 5 },
				{ startLine: 6, endLine: 10 },
			],
		});
	});

	test("evaluates the raising-side bands independently of a handler-side exemption", async () => {
		const raising = (n: string) => [
			`def ${n}(x):`,
			"    if not x:",
			"        raise AError()",
			"    return x",
		];
		const source = join([
			"class AError(Exception):",
			"    pass",
			"class BError(Exception):",
			"    pass",
			...guarded("g", "raise AError()", "OSError"),
			...["a", "b", "c"].flatMap(raising),
		]);
		const [record] = (await scan({ "d.py": source })).density;
		expect(record?.facts.handlerFunctions).toBe(1);
		expect(record?.triage).toEqual({ band: "needs-model", bands: ["N3"], reason: null });
	});

	test("leaves stubs out of the raise density and needs a real raising function (N4)", async () => {
		const stub = (n: string) => [`def ${n}(x):`, "    raise NotImplementedError"];
		const stubs = join(["a", "b", "c", "d", "e", "f", "g"].flatMap(stub));
		expect(await density({ "d.py": stubs })).toEqual([
			{ band: "exempt", bands: [], reason: "no-handling" },
		]);
		const check = (n: string) => [
			`def ${n}(x):`,
			...[1, 2].flatMap((i) => [`    if x == ${i}:`, "        raise ValueError(x)"]),
		];
		const mixed = join([...["a", "b", "c"].flatMap(check), ...["d", "e", "f"].flatMap(stub)]);
		const [record] = (await scan({ "d.py": mixed })).density;
		expect(record?.facts).toMatchObject({ raiseSites: 6, raisingFunctions: 3 });
		// the stubs stay out of the denominator: 6 raises over the 15 lines of the three real functions
		expect(record?.facts.raiseDensity).toBe(0.4);
	});

	test("routes a base rule that meets a handler-side exemption to a model as a conflict (N5)", () => {
		const quiet = scanFacts({ handlers: 5, handlerFunctions: 1, avoidable: 3 });
		const input = { rules: ["R2"], chainLinks: 0 } as unknown as DensityInput;
		expect(densityTriage(input, quiet)).toEqual({
			band: "needs-model",
			bands: ["N5-conflict"],
			reason: null,
		});
		// without a base rule the same exemption just exempts the module
		const none = { rules: [], chainLinks: 0 } as unknown as DensityInput;
		expect(densityTriage(none, quiet)).toEqual({
			band: "exempt",
			bands: [],
			reason: "single-aggregation",
		});
	});

	test("counts nested tries once in the try line share", async () => {
		const source = join([
			"def f(x):",
			"    try:",
			"        try:",
			"            return load(x)",
			"        except KeyError:",
			"            return None",
			"    except OSError:",
			"        return None",
		]);
		const [record] = (await scan({ "d.py": source })).density;
		expect(record?.facts.tryLineShare).toBeLessThanOrEqual(1);
		expect(record?.facts.tryBlocks).toBe(2);
	});

	test("shows the try region of the sites that triggered the band, not the whole function", async () => {
		const filler = Array.from({ length: 40 }, (_, i) => `    step_${i}(x)`);
		const source = join([
			"def f(x):",
			...filler,
			"    try:",
			"        return load(x)",
			"    except Exception:",
			"        pass",
			...filler,
			"def g(x):",
			"    try:",
			"        return load(x)",
			"    except Exception:",
			"        pass",
		]);
		const [found] = kind(await findings({ "d.py": source }), "aposd.exception-density");
		const spans = found?.facts?.packetSpans as { startLine: number; endLine: number }[];
		expect(spans[0]).toEqual({ startLine: 40, endLine: 47 });
		expect(found?.facts?.packetPartial).toBeNull();
	});

	test("shows four of the functions when more carry the sites, noting the rest as partial", async () => {
		const partial = (n: string) => [
			`def ${n}(x):`,
			"    setup(x)",
			"    try:",
			"        return load(x)",
			"    except Exception:",
			"        pass",
		];
		const source = join(["a", "b", "c", "d", "e"].flatMap(partial));
		const [found] = kind(await findings({ "d.py": source }), "aposd.exception-density");
		expect(found?.facts?.packetPartial).toEqual({ shown: 4, total: 5, unit: "functions" });
		expect(found?.facts?.packetSpans).toHaveLength(4);
	});
});
