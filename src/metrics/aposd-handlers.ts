/**
 * Exception-density detector (APOSD "define errors out of existence"): handlers that change
 * nothing for the caller, translate one failure into many types, or log and re-raise at every
 * layer. Rules: R1 blanket concealment, R2 avoidable handlers (sub-rules W1a repeated defaults in
 * one function, W1b repeated non-raising handlers, W2 local exception classes the function never
 * raises), R2w widened avoidable handlers, R3 translation fan-out, R4 log-and-rethrow chain.
 * Every witness is advisory (see PROMOTION_BAR in aposd-types.ts).
 */
import type { Finding, Range } from "../contract/index.ts";
import type { CallableFact, HandlerFact } from "../python/aposd-facts.ts";
import {
	type DensityFacts,
	type DensityInput,
	densityFacts,
	densityPacket,
	densityTriage,
} from "./aposd-density-triage.ts";
import { blanketRanges, caughtNames, isDefault, typeKey } from "./aposd-exceptions.ts";
import {
	ADVISORY,
	APOSD_THRESHOLDS,
	type AposdFile,
	baseFacts,
	type Confidence,
	lastSegment,
	lineSpan,
	type Triage,
} from "./aposd-types.ts";

interface Site {
	startLine: number;
	endLine: number;
	subRules?: SubRule[];
}

type SubRule = "W1a" | "W1b" | "W2";

interface Witness {
	rule: "R1" | "R2" | "R2w" | "R3" | "R4";
	confidence: Confidence;
	members: Site[];
}

const NARROW_DEFAULTS = new Set([
	"KeyError",
	"IndexError",
	"FileNotFoundError",
	"FileExistsError",
	"NotADirectoryError",
	"IsADirectoryError",
]);

const siteOf = (range: Range): Site => lineSpan(range);

/** Every handler but the first of each group sharing `keyOf`, for groups of at least `min` handlers. */
function repeats(
	handlers: readonly HandlerFact[],
	keyOf: (handler: HandlerFact) => string,
	min = 2,
): HandlerFact[] {
	const groups = new Map<string, HandlerFact[]>();
	for (const handler of handlers) {
		const key = `${handler.callable}\0${keyOf(handler)}`;
		groups.set(key, [...(groups.get(key) ?? []), handler]);
	}
	return [...groups.values()].filter((group) => group.length >= min).flatMap((g) => g.slice(1));
}

interface Context {
	file: AposdFile;
	handlers: HandlerFact[];
	/** Exception classes defined in this module. */
	local: ReadonlySet<string>;
}

function raisesItself(fn: CallableFact | undefined, names: readonly string[]): boolean {
	return fn?.raised.some((raised) => names.includes(lastSegment(raised))) ?? false;
}

/** The avoidable handlers by sub-rule; one handler may meet several. */
function avoidableBySubRule(ctx: Context): Map<SubRule, HandlerFact[]> {
	const defaults = ctx.handlers.filter(isDefault);
	const nonRaising = ctx.handlers.filter((handler) => !handler.reraises);
	return new Map<SubRule, HandlerFact[]>([
		["W1a", repeats(defaults, (h) => h.outcomeKey, APOSD_THRESHOLDS.avoidableRepeatInFunction)],
		["W1b", repeats(nonRaising, (h) => `${typeKey(h.exceptionType)}\0${h.maskedKey}`)],
		[
			"W2",
			defaults.filter((handler) => {
				const names = caughtNames(handler).filter((name) => ctx.local.has(name));
				const fn =
					handler.callable === null ? undefined : ctx.file.facts.callables[handler.callable];
				return names.length > 0 && !raisesItself(fn, names);
			}),
		],
	]);
}

function narrowDefaults(ctx: Context): HandlerFact[] {
	return ctx.handlers.filter((handler) => {
		const names = caughtNames(handler);
		return isDefault(handler) && names.length > 0 && names.every((n) => NARROW_DEFAULTS.has(n));
	});
}

const bySite = (a: Site, b: Site): number => a.startLine - b.startLine || a.endLine - b.endLine;

function avoidableWitnesses(ctx: Context): {
	witnesses: Witness[];
	counts: Record<SubRule, number>;
	avoidable: number;
	avoidableWide: number;
} {
	const subs = avoidableBySubRule(ctx);
	const counts = {
		W1a: subs.get("W1a")?.length ?? 0,
		W1b: subs.get("W1b")?.length ?? 0,
		W2: subs.get("W2")?.length ?? 0,
	};
	const tagged = new Map<HandlerFact, SubRule[]>();
	for (const [rule, list] of subs)
		for (const handler of list) tagged.set(handler, [...(tagged.get(handler) ?? []), rule]);
	const test = (count: number): boolean =>
		count >= APOSD_THRESHOLDS.avoidableHandlers &&
		count >= ctx.handlers.length * APOSD_THRESHOLDS.avoidableShare;
	const wide = [...new Set([...tagged.keys(), ...narrowDefaults(ctx)])];
	const sizes = { avoidable: tagged.size, avoidableWide: wide.length };
	if (test(tagged.size)) {
		const members = [...tagged].map(([h, subRules]) => ({ ...siteOf(h.range), subRules }));
		return {
			witnesses: [{ rule: "R2", confidence: ADVISORY, members: members.sort(bySite) }],
			counts,
			...sizes,
		};
	}
	const witnesses: Witness[] = test(wide.length)
		? [
				{
					rule: "R2w",
					confidence: ADVISORY,
					members: wide.map((h) => siteOf(h.range)).sort(bySite),
				},
			]
		: [];
	return { witnesses, counts, ...sizes };
}

function fanOutWitnesses(ctx: Context): Witness[] {
	const translating = ctx.handlers.filter(
		(handler) => handler.raisedName !== null && ctx.local.has(lastSegment(handler.raisedName)),
	);
	const raised = new Set(translating.map((h) => lastSegment(h.raisedName ?? "")));
	const caught = new Set(translating.flatMap(caughtNames));
	const perCaught = new Map<string, Set<string>>();
	for (const handler of translating)
		for (const name of caughtNames(handler))
			perCaught.set(
				name,
				(perCaught.get(name) ?? new Set()).add(lastSegment(handler.raisedName ?? "")),
			);
	const mapsToMany = [...perCaught.values()].some((classes) => classes.size >= 2);
	if (raised.size < APOSD_THRESHOLDS.fanOutTypes || !(raised.size > caught.size || mapsToMany))
		return [];
	return [
		{
			rule: "R3",
			confidence: ADVISORY,
			members: translating.map((h) => siteOf(h.range)).sort(bySite),
		},
	];
}

/** Functions among `fns` that call another of them by name (module-level) or as `self.` method. */
function chainLinks(fns: readonly CallableFact[]): number {
	let links = 0;
	for (const from of fns) {
		const locals = new Set(from.locals);
		for (const to of fns) {
			if (to === from) continue;
			const calls = from.calls.some((callee) =>
				callee.kind === "name"
					? to.name === callee.name && to.classIndex === null && !locals.has(callee.name)
					: to.name === callee.name && to.classIndex !== null && to.classIndex === from.classIndex,
			);
			if (calls) links += 1;
		}
	}
	return links;
}

/** The log-and-rethrow handlers, the functions holding them and the calls linking those functions. */
function chainInfo(ctx: Context): { logged: HandlerFact[]; functions: number; links: number } {
	const logged = ctx.handlers.filter((handler) => handler.bareReraise);
	const functions = new Set(logged.map((handler) => handler.callable));
	const fns = [...functions].flatMap((at) => {
		const fn = at === null ? undefined : ctx.file.facts.callables[at];
		return fn === undefined ? [] : [fn];
	});
	return { logged, functions: functions.size, links: chainLinks(fns) };
}

type Chain = ReturnType<typeof chainInfo>;

function chainWitnesses(chain: Chain): Witness[] {
	if (chain.functions < APOSD_THRESHOLDS.rethrowChain || chain.links < 2) return [];
	return [
		{
			rule: "R4",
			confidence: ADVISORY,
			members: chain.logged.map((h) => siteOf(h.range)).sort(bySite),
		},
	];
}

function blanketWitnesses(file: AposdFile): Witness[] {
	const members = blanketRanges(file).map(siteOf);
	return members.length >= APOSD_THRESHOLDS.blanketSites
		? [{ rule: "R1", confidence: ADVISORY, members: members.sort(bySite) }]
		: [];
}

function moduleHandlers(file: AposdFile): HandlerFact[] {
	return file.facts.tries
		.flatMap((attempt) => attempt.handlers)
		.filter((handler) => handler.callable !== null);
}

/** Everything triage learned about one module, whatever band it landed in. */
export interface DensityRecord {
	path: string;
	triage: Triage;
	facts: DensityFacts;
	finding: Finding | null;
}

function toFinding(
	input: DensityInput,
	found: readonly Witness[],
	triage: Triage,
	facts: DensityFacts,
	counts: Record<SubRule, number>,
): Finding {
	const { file } = input;
	const { sites: trigger, packet, priority } = densityPacket(input, triage);
	const sites = found.length > 0 ? witnessLines(found) : trigger;
	const first = sites.length > 0 ? Math.min(...sites.map((site) => site.startLine)) : 1;
	const last = sites.length > 0 ? Math.max(...sites.map((site) => site.endLine)) : 1;
	const flagged = triage.band === "flag";
	const names = found.map((w) => w.rule).join(", ");
	return {
		kind: "aposd.exception-density",
		path: file.file.path,
		range: { start: { line: first }, end: { line: last } },
		summary: flagged
			? `exception handling adds special cases the interface could define away (${names}); handle them in one place, narrow them or change what counts as an error`
			: `exception handling or raising in this module; routed to a model to judge whether the failures are needed where they are (${triage.bands.join(", ")})`,
		facts: {
			...baseFacts(file),
			ownerKey: "module",
			identityState: "identified",
			identityReason: null,
			confidence: ADVISORY,
			rules: found.map((w) => w.rule),
			witnesses: found,
			handlers: facts.handlers,
			tryBlocks: facts.tryBlocks,
			avoidableW1a: counts.W1a,
			avoidableW1b: counts.W1b,
			avoidableW2: counts.W2,
			members: sites,
			triage: triage.band,
			triageBands: triage.bands,
			triagePriority: priority,
			densityFacts: facts,
			packetSpans: packet.spans,
			packetPartial: packet.partial,
		},
	};
}

function witnessLines(found: readonly Witness[]): Site[] {
	const sites = found.flatMap((w) =>
		w.members.map(({ startLine, endLine }) => ({ startLine, endLine })),
	);
	return sites.sort(bySite);
}

/** The triage record of one module (null for test sources, which are never triaged). */
export function densityRecord(
	file: AposdFile,
	exceptions: ReadonlySet<string>,
): DensityRecord | null {
	if (file.sourceSet === "test") return null;
	const handlers = moduleHandlers(file);
	const local = new Set(
		file.facts.classes.filter((cls) => exceptions.has(cls.name)).map((cls) => cls.name),
	);
	const ctx: Context = { file, handlers, local };
	const avoidable = avoidableWitnesses(ctx);
	const chain = chainInfo(ctx);
	const found = [
		...avoidable.witnesses,
		...fanOutWitnesses(ctx),
		...chainWitnesses(chain),
		...blanketWitnesses(file),
	];
	const input: DensityInput = {
		file,
		handlers,
		local,
		rules: found.map((w) => w.rule),
		avoidable: avoidable.avoidable,
		avoidableWide: avoidable.avoidableWide,
		chainLinks: chain.links,
		ruleSites: witnessLines(found),
	};
	const facts = densityFacts(input);
	const triage = densityTriage(input, facts);
	return {
		path: file.file.path,
		triage,
		facts,
		finding:
			triage.band === "exempt" ? null : toFinding(input, found, triage, facts, avoidable.counts),
	};
}

/** One finding per module that triage flags or routes to a model; none for exempt modules. */
export function densityFindings(file: AposdFile, exceptions: ReadonlySet<string>): Finding[] {
	const finding = densityRecord(file, exceptions)?.finding;
	return finding === undefined || finding === null ? [] : [finding];
}
