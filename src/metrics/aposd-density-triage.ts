/**
 * Deterministic triage of exception-density candidates per module: computes the counts a number
 * can decide, drops modules whose handling is an aggregation point, boundary or cleanup, flags the
 * strict shapes of the base rules and routes the ambiguous bands (N1 base rule below strict, N2
 * near-miss, N3 raising side, N4 validation density) to a model. Nothing here judges whether the
 * errors could be defined away.
 */
import type { CallableFact, HandlerFact, TryFact } from "../python/aposd-facts.ts";
import { blanketRanges, isBroad, isDefault, isSilentBroad } from "./aposd-exceptions.ts";
import {
	type AposdFile,
	CATCH_ALL,
	type LineSpan,
	lastSegment,
	lineSpan,
	type PacketSpans,
	round3,
	sumBy,
	APOSD_THRESHOLDS as T,
	type Triage,
} from "./aposd-types.ts";

export interface DensityFacts {
	handlers: number;
	tryBlocks: number;
	importTimeTries: number;
	tryLineShare: number;
	defaultHandlers: number;
	defaultShare: number;
	silentBroadHandlers: number;
	broadHandlers: number;
	reraisingHandlers: number;
	bareReraiseHandlers: number;
	translationHandlers: number;
	translationTargets: number;
	handlerFunctions: number;
	maxHandlersPerFunction: number;
	suppressSites: number;
	broadSuppressSites: number;
	blanketSites: number;
	avoidable: number;
	avoidableWide: number;
	localExceptionClasses: number;
	raisingFunctions: number;
	raisingShare: number;
	raiseSites: number;
	raiseDensity: number;
}

/** What the base rules already computed, so triage never recomputes their logic. */
export interface DensityInput {
	file: AposdFile;
	handlers: readonly HandlerFact[];
	local: ReadonlySet<string>;
	/** Base rules that fired (R1, R2, R2w, R3, R4). */
	rules: readonly string[];
	avoidable: number;
	avoidableWide: number;
	chainLinks: number;
	/** Lines of the sites that make the base rules fire. */
	ruleSites: readonly LineSpan[];
}

const ratio = (part: number, whole: number): number => (whole === 0 ? 0 : round3(part / whole));

const isTranslation = (handler: HandlerFact, local: ReadonlySet<string>): boolean =>
	handler.raisedName !== null && local.has(lastSegment(handler.raisedName));

type HandlerShape = Pick<
	DensityFacts,
	| "defaultHandlers"
	| "defaultShare"
	| "silentBroadHandlers"
	| "broadHandlers"
	| "reraisingHandlers"
	| "bareReraiseHandlers"
	| "translationHandlers"
	| "translationTargets"
	| "handlerFunctions"
	| "maxHandlersPerFunction"
>;
type RaiseShape = Pick<
	DensityFacts,
	"localExceptionClasses" | "raisingFunctions" | "raisingShare" | "raiseSites" | "raiseDensity"
>;

function handlerShape(input: DensityInput): HandlerShape {
	const { handlers, local } = input;
	const translating = handlers.filter((handler) => isTranslation(handler, local));
	const perFunction = new Map<number | null, number>();
	for (const handler of handlers)
		perFunction.set(handler.callable, (perFunction.get(handler.callable) ?? 0) + 1);
	return {
		defaultHandlers: handlers.filter(isDefault).length,
		defaultShare: ratio(handlers.filter(isDefault).length, handlers.length),
		silentBroadHandlers: handlers.filter(isSilentBroad).length,
		broadHandlers: handlers.filter((handler) => isBroad(handler.exceptionType)).length,
		reraisingHandlers: handlers.filter((handler) => handler.reraises).length,
		bareReraiseHandlers: handlers.filter((handler) => handler.bareReraise).length,
		translationHandlers: translating.length,
		translationTargets: new Set(translating.map((h) => lastSegment(h.raisedName ?? ""))).size,
		handlerFunctions: perFunction.size,
		maxHandlersPerFunction: Math.max(0, ...perFunction.values()),
	};
}

/** Share of top-level source lines inside a function-level try; nested tries count once. */
function tryShare(file: AposdFile): number {
	const covered = new Set<number>();
	for (const attempt of file.facts.tries)
		if (attempt.callable !== null)
			for (let line = attempt.range.start.line; line <= attempt.range.end.line; line += 1)
				covered.add(line);
	const top = file.facts.callables.filter((fn) => fn.parentCallable === null);
	return ratio(
		covered.size,
		sumBy(top, (fn) => fn.sloc),
	);
}

/** Raise counts leave out stubs (`NotImplementedError`, abstract): they declare, they do not validate. */
function raiseShape(input: DensityInput): RaiseShape {
	const { file } = input;
	const real = file.facts.callables.filter((fn) => !fn.stub);
	const top = real.filter((fn) => fn.parentCallable === null);
	const raising = top.filter((fn) => fn.raiseSites > 0);
	const raiseSites = sumBy(real, (fn) => fn.raiseSites);
	return {
		localExceptionClasses: file.facts.classes.filter((cls) => input.local.has(cls.name)).length,
		raisingFunctions: raising.length,
		raisingShare: ratio(raising.length, top.length),
		raiseSites,
		raiseDensity: ratio(
			raiseSites,
			sumBy(top, (fn) => fn.sloc),
		),
	};
}

export function densityFacts(input: DensityInput): DensityFacts {
	const { file, handlers } = input;
	const suppresses = file.facts.suppresses;
	return {
		handlers: handlers.length,
		tryBlocks: file.facts.tries.length,
		importTimeTries: file.facts.tries.filter((attempt) => attempt.callable === null).length,
		tryLineShare: tryShare(file),
		suppressSites: suppresses.length,
		broadSuppressSites: suppresses.filter((item) =>
			item.types.some((type) => CATCH_ALL.has(lastSegment(type))),
		).length,
		blanketSites: blanketRanges(file).length,
		avoidable: input.avoidable,
		avoidableWide: input.avoidableWide,
		...handlerShape(input),
		...raiseShape(input),
	};
}

const raisingSide = (facts: DensityFacts): boolean =>
	facts.localExceptionClasses >= T.triageRaisingClasses &&
	facts.raisingFunctions >= T.triageRaisingFunctions &&
	facts.raisingShare >= T.triageRaisingShare;

/** Why a module with no handling at all is dropped; null when it raises enough to be judged. */
function untouched(facts: DensityFacts): string | null {
	if (facts.handlers > 0 || facts.suppressSites > 0 || facts.raiseSites >= T.triageRaiseSites)
		return null;
	// The raising-side band (N3) judges modules that raise without handling; it is not "no handling".
	if (raisingSide(facts)) return null;
	if (facts.localExceptionClasses > 0 && facts.raiseSites === 0) return "declarations-only";
	return facts.importTimeTries > 0 ? "import-time-only" : "no-handling";
}

/** Handler-side exemptions: they say the handling is acceptable, not that the raising is. */
function handlerExemption(facts: DensityFacts, rules: readonly string[]): string | null {
	if (facts.handlers === 0) return null;
	if (facts.handlerFunctions === 1 && facts.defaultHandlers === 0 && facts.suppressSites === 0)
		return "single-aggregation";
	if (rules.includes("R4")) return null;
	// A translating handler always raises, so "every other handler re-raises" is "every handler raises".
	if (
		facts.translationHandlers > 0 &&
		facts.translationTargets <= 1 &&
		facts.reraisingHandlers === facts.handlers
	)
		return "boundary-collapse";
	const cleanup =
		facts.reraisingHandlers === facts.handlers &&
		facts.translationHandlers === 0 &&
		facts.broadSuppressSites === 0;
	return cleanup ? "cleanup-only" : null;
}

/** The base rules whose firing is strict enough to flag without a model. */
function strictBands(facts: DensityFacts, rules: readonly string[], links: number): string[] {
	const strict: [string, boolean][] = [
		[
			"R2",
			facts.avoidable >= T.triageStrictR2Handlers &&
				facts.avoidable >= facts.handlers * T.triageStrictR2Share,
		],
		[
			"R2w",
			facts.avoidableWide >= T.triageStrictR2wHandlers &&
				facts.avoidableWide >= facts.handlers * T.triageStrictR2wShare,
		],
		["R1", facts.blanketSites >= T.triageStrictBlanketSites],
		["R3", facts.translationTargets >= T.triageStrictTargets],
		[
			"R4",
			facts.bareReraiseHandlers >= T.triageStrictChainHandlers && links >= T.triageStrictChainLinks,
		],
	];
	return strict.filter(([rule, ok]) => ok && rules.includes(rule)).map(([rule]) => rule);
}

const nearMiss = (facts: DensityFacts): boolean =>
	facts.silentBroadHandlers >= T.triageSilentBroadHandlers ||
	facts.broadSuppressSites >= T.triageBroadSuppressSites ||
	(facts.translationHandlers >= T.triageTranslationHandlers &&
		facts.translationTargets >= T.triageTranslationTargets);

const denseValidation = (facts: DensityFacts): boolean =>
	facts.raisingFunctions >= 1 &&
	facts.raiseSites >= T.triageRaiseSites &&
	facts.raiseDensity >= T.triageRaiseDensity;

/**
 * Handler-side bands (N1 base rule below strict, N2 near-miss) are cancelled by a handler-side
 * exemption, except that a base rule firing against an exemption is a conflict a model settles
 * (N5). The raising-side bands (N3, N4) never depend on the handlers.
 */
function modelBands(facts: DensityFacts, rules: readonly string[], exemption: string | null) {
	const bands: string[] = [];
	if (exemption === null) {
		if (rules.length > 0) bands.push("N1");
		if (nearMiss(facts)) bands.push("N2");
	} else if (rules.length > 0) bands.push("N5-conflict");
	if (raisingSide(facts)) bands.push("N3");
	if (denseValidation(facts)) bands.push("N4");
	return bands;
}

export function densityTriage(input: DensityInput, facts: DensityFacts): Triage {
	const strict = strictBands(facts, input.rules, input.chainLinks);
	if (strict.length > 0) return { band: "flag", bands: strict, reason: null };
	const exemption = handlerExemption(facts, input.rules);
	const bands = modelBands(facts, input.rules, exemption);
	return bands.length > 0
		? { band: "needs-model", bands, reason: null }
		: { band: "exempt", bands: [], reason: exemption ?? untouched(facts) ?? "no-band" };
}

interface Site {
	span: LineSpan;
	weight: number;
}

/** The try statement a handler sits in (its whole span is the context a reader needs). */
function tryOf(file: AposdFile): Map<HandlerFact, TryFact> {
	const found = new Map<HandlerFact, TryFact>();
	for (const attempt of file.facts.tries)
		for (const handler of attempt.handlers) found.set(handler, attempt);
	return found;
}

/** The sites that put the module in the bands it landed in. */
function triggerSites(input: DensityInput, triage: Triage): Site[] {
	const { file, handlers, local } = input;
	const within = tryOf(file);
	const handlerSite = (handler: HandlerFact): Site => ({
		span: lineSpan(within.get(handler)?.range ?? handler.range),
		weight: 1,
	});
	const bands = new Set(triage.bands);
	const ruled = ["N1", "N5-conflict"].some((band) => bands.has(band)) || triage.band === "flag";
	const sites: Site[] = ruled ? input.ruleSites.map((span) => ({ span, weight: 1 })) : [];
	if (bands.has("N2")) {
		const translating = handlers.filter((handler) => isTranslation(handler, local));
		sites.push(
			...handlers.filter(isSilentBroad).map(handlerSite),
			...(translating.length >= T.triageTranslationHandlers ? translating.map(handlerSite) : []),
			...file.facts.suppresses
				.filter((item) => item.types.some((type) => CATCH_ALL.has(lastSegment(type))))
				.map((item) => ({ span: lineSpan(item.range), weight: 1 })),
		);
	}
	if (bands.has("N3") || bands.has("N4"))
		for (const fn of file.facts.callables)
			if (!fn.stub && fn.raiseSites > 0)
				sites.push({ span: lineSpan(fn.range), weight: fn.raiseSites });
	// A site two bands share (a try that is both a base-rule member and a silent broad handler) counts once.
	const unique = new Map(
		sites.map((site) => [`${site.span.startLine}:${site.span.endLine}`, site]),
	);
	return [...unique.values()].sort(
		(a, b) => a.span.startLine - b.span.startLine || a.span.endLine - b.span.endLine,
	);
}

const CONTEXT_LINES = 2;

/** The outermost function whose lines contain `line`, if any. */
function enclosing(file: AposdFile, line: number): CallableFact | undefined {
	return file.facts.callables.find(
		(fn) => fn.parentCallable === null && fn.range.start.line <= line && line <= fn.range.end.line,
	);
}

/** What the model sees: per enclosing function the region of its sites plus context, heaviest first. */
function packetOf(file: AposdFile, sites: readonly Site[]): PacketSpans {
	const regions = new Map<CallableFact | Site, { span: LineSpan; weight: number }>();
	for (const site of sites) {
		const fn = enclosing(file, site.span.startLine);
		const key = fn ?? site;
		const have = regions.get(key);
		regions.set(key, {
			span: {
				startLine: Math.min(have?.span.startLine ?? Infinity, site.span.startLine),
				endLine: Math.max(have?.span.endLine ?? 0, site.span.endLine),
			},
			weight: (have?.weight ?? 0) + site.weight,
		});
	}
	const ranked = [...regions]
		.map(([key, region]) => {
			const fn = "range" in key ? key : undefined;
			return {
				weight: region.weight,
				span: {
					startLine: Math.max(fn?.range.start.line ?? 1, region.span.startLine - CONTEXT_LINES),
					endLine: Math.min(fn?.range.end.line ?? Infinity, region.span.endLine + CONTEXT_LINES),
				},
			};
		})
		.sort((a, b) => b.weight - a.weight || a.span.startLine - b.span.startLine);
	const shown = ranked.slice(0, T.triageMaxSpans);
	return {
		spans: shown.map((item) => item.span).sort((a, b) => a.startLine - b.startLine),
		partial:
			ranked.length > shown.length
				? { shown: shown.length, total: ranked.length, unit: "functions" }
				: null,
	};
}

/** The sites, the code packet and the ask priority (total site weight) of a triaged module. */
export function densityPacket(
	input: DensityInput,
	triage: Triage,
): { sites: LineSpan[]; packet: PacketSpans; priority: number } {
	const sites = triggerSites(input, triage);
	return {
		sites: sites.map((site) => site.span),
		packet: packetOf(input.file, sites),
		priority: sites.reduce((total, site) => total + site.weight, 0),
	};
}
