/**
 * Pass-through variables: a parameter that is only handed down a chain of resolved calls,
 * measured along the shortest resolved chain to a read.
 */
import type { Finding } from "../contract/index.ts";
import type { CallableFact, PassSite } from "../python/aposd-facts.ts";
import {
	APOSD_THRESHOLDS,
	type AposdFile,
	baseFacts,
	ownerCounts,
	ownerFacts,
} from "./aposd-types.ts";

interface Hop {
	fn: CallableFact;
	param: string;
}

function resolveCallee(file: AposdFile, from: CallableFact, site: PassSite): CallableFact | null {
	const { callables } = file.facts;
	const callee = site.callee;
	if (callee.kind === "other") return null;
	// A name the caller itself binds (parameter, loop variable, assignment, import) is not the module function.
	if (callee.kind === "name" && from.locals.includes(callee.name)) return null;
	const matches =
		callee.kind === "name"
			? callables.filter(
					(fn) => fn.name === callee.name && fn.classIndex === null && fn.parentCallable === null,
				)
			: callables.filter((fn) => fn.name === callee.name && fn.classIndex !== null);
	// A same-named method on another class may override it: not a resolved call.
	const [only] = matches;
	const sameClass = only !== undefined && only.classIndex === from.classIndex;
	return matches.length === 1 && (callee.kind === "name" || sameClass) ? (only ?? null) : null;
}

function calleeParam(callee: CallableFact, site: PassSite): string | null {
	const offset = callee.classIndex !== null && !callee.decorators.includes("staticmethod") ? 1 : 0;
	const params = callee.params;
	if (site.arg.kind === "positional") {
		const target = params[site.arg.index + (site.callee.kind === "self-method" ? offset : 0)];
		return target?.kind === "positional" ? target.name : null;
	}
	if (site.arg.kind === "keyword") {
		const name = site.arg.name;
		const target = params.find((param) => param.name === name);
		return target !== undefined && target.kind !== "var-positional" && target.kind !== "var-keyword"
			? target.name
			: null;
	}
	return null;
}

function isPure(fn: CallableFact, param: string): boolean {
	const use = fn.paramUses.find((candidate) => candidate.param === param);
	return use !== undefined && use.otherUses === 0 && use.passes.length > 0;
}

/**
 * A layer below the root that converts the parameter and works with the result has a use for it,
 * so the chain ends there. The root is where the value enters the chain and is not judged this way.
 */
function converts(fn: CallableFact, param: string): boolean {
	const use = fn.paramUses.find((candidate) => candidate.param === param);
	return isPure(fn, param) && use?.passes.every((site) => site.converts) === true;
}

/** Mutual recursion defeats caching, so each root gets a bounded number of search steps. */
const SEARCH_BUDGET = 2000;

interface Search {
	stack: Set<string>;
	memo: Map<string, Best>;
	steps: number;
}

interface Best {
	/** Shortest chain of pure hops ending where the value is actually read. */
	used: Hop[] | null;
	/** Longest chain of pure hops to a read: the deepest single pass site. */
	deepest: Hop[] | null;
	/** Longest run of pure hops that ends in a call that cannot be resolved. */
	unresolvedHops: number;
	/** In-progress search nodes this result depended on; such a result is not cached. */
	cuts: Set<string>;
}

function explorePass(file: AposdFile, hop: Hop, site: PassSite, search: Search): Best | null {
	const callee = resolveCallee(file, hop.fn, site);
	const param = callee === null ? null : calleeParam(callee, site);
	if (callee === null || param === null) return null;
	return explore(file, { fn: callee, param }, search);
}

/** Fold one pass destination (null = unresolved) into the best chain from `hop`. */
function absorb(best: Best, hop: Hop, sub: Best | null): void {
	if (sub === null) {
		best.unresolvedHops = Math.max(best.unresolvedHops, 1);
		return;
	}
	for (const cut of sub.cuts) best.cuts.add(cut);
	if (sub.used !== null && (best.used === null || sub.used.length + 1 < best.used.length))
		best.used = [hop, ...sub.used];
	if (
		sub.deepest !== null &&
		(best.deepest === null || sub.deepest.length + 1 > best.deepest.length)
	)
		best.deepest = [hop, ...sub.deepest];
	if (sub.unresolvedHops > 0)
		best.unresolvedHops = Math.max(best.unresolvedHops, sub.unresolvedHops + 1);
}

/**
 * Shortest chain to a read from one parameter. Cached per (function, parameter) unless the result was cut short by a
 * cycle back to a node still being explored, so mutual recursion cannot make the answer order-dependent.
 * Any unresolved pass anywhere below a hop makes the chain unconfirmed.
 */
function explore(file: AposdFile, hop: Hop, search: Search): Best {
	const { stack, memo } = search;
	const key = `${hop.fn.index}:${hop.param}`;
	const known = memo.get(key);
	if (known !== undefined) return known;
	const use = hop.fn.paramUses.find((candidate) => candidate.param === hop.param);
	if (use === undefined) return { used: null, deepest: null, unresolvedHops: 0, cuts: new Set() };
	if (stack.has(key)) return { used: null, deepest: null, unresolvedHops: 0, cuts: new Set([key]) };
	// An empty stack means this hop is the root of the search.
	const converting = stack.size > 0 && converts(hop.fn, hop.param);
	if (!isPure(hop.fn, hop.param) || converting) {
		const read = use.otherUses > 0 || converting ? [hop] : null;
		return { used: read, deepest: read, unresolvedHops: 0, cuts: new Set() };
	}
	search.steps += 1;
	if (search.steps > SEARCH_BUDGET)
		return { used: null, deepest: null, unresolvedHops: 1, cuts: new Set() };
	stack.add(key);
	const best: Best = { used: null, deepest: null, unresolvedHops: 0, cuts: new Set() };
	for (const site of use.passes) absorb(best, hop, explorePass(file, hop, site, search));
	stack.delete(key);
	best.cuts.delete(key);
	if (best.unresolvedHops > 0) {
		best.used = null;
		best.deepest = null;
	}
	if (best.cuts.size === 0) memo.set(key, best);
	return best;
}

export interface VariableAnalysis {
	findings: Finding[];
	unconfirmed: number;
}

function pureHops(file: AposdFile): Hop[] {
	const pure: Hop[] = [];
	for (const fn of file.facts.callables) {
		const receiver = fn.classIndex !== null && !fn.decorators.includes("staticmethod") ? 1 : 0;
		for (const param of fn.params.slice(receiver))
			if (isPure(fn, param.name)) pure.push({ fn, param: param.name });
	}
	return pure;
}

/** The pure parameter a pass site hands the value to, when the call resolves. */
function pureTarget(file: AposdFile, hop: Hop, site: PassSite): string | null {
	const callee = resolveCallee(file, hop.fn, site);
	const param = callee === null ? null : calleeParam(callee, site);
	return callee !== null && param !== null && isPure(callee, param)
		? `${callee.index}:${param}`
		: null;
}

const keyOf = (hop: Hop): string => `${hop.fn.index}:${hop.param}`;

/** Keys of the pure parameters this hop hands its value to, other than itself. */
function handedTo(file: AposdFile, hop: Hop): string[] {
	const use = hop.fn.paramUses.find((candidate) => candidate.param === hop.param);
	const keys = (use?.passes ?? []).map((site) => pureTarget(file, hop, site));
	return keys.filter((key): key is string => key !== null && key !== keyOf(hop));
}

/**
 * Pure parameters that another pure parameter is handed to: never chain roots. The search stops at a layer that
 * converts the value, so such a layer only hides what it hands to while it is itself reached from above; a
 * converting layer that nothing reaches is a root, and what it hands to is reached through it. Converting layers
 * that another converting layer reaches are dropped together, so definition order cannot change the result.
 */
function reachedKeys(file: AposdFile, pure: readonly Hop[]): Set<string> {
	const reached = new Set<string>();
	const converting = pure.filter((hop) => converts(hop.fn, hop.param));
	for (const hop of pure)
		if (!converting.includes(hop)) for (const key of handedTo(file, hop)) reached.add(key);
	let roots = converting.filter((hop) => !reached.has(keyOf(hop)));
	for (;;) {
		const among = new Set(roots.flatMap((hop) => handedTo(file, hop)));
		const next = roots.filter((hop) => !among.has(keyOf(hop)));
		if (next.length === roots.length) break;
		roots = next;
	}
	for (const hop of roots) for (const key of handedTo(file, hop)) reached.add(key);
	return reached;
}

function variableFinding(
	file: AposdFile,
	root: Hop,
	chain: Hop[],
	counts: Map<string, number>,
	chainSelection: "shortest" | "deepest-site",
): Finding {
	const key = `${root.fn.ownerKey}#${root.param}`;
	const intermediates = chain.length - 1;
	return {
		kind: "aposd.pass-through-variable",
		path: file.file.path,
		range: root.fn.range,
		summary: `parameter ${root.param} of ${root.fn.name} is only passed down ${intermediates} functions before ${chain.at(-1)?.fn.name ?? "its use"} reads it`,
		facts: {
			...baseFacts(file),
			...ownerFacts(key, new Map([[key, counts.get(root.fn.ownerKey) ?? 1]])),
			parameter: root.param,
			intermediates,
			chain: chain.map((hop) => ({
				function: hop.fn.name,
				parameter: hop.param,
				line: hop.fn.range.start.line,
				endLine: hop.fn.range.end.line,
			})),
			chainSelection,
			minDeepIntermediates: APOSD_THRESHOLDS.passThroughDeepIntermediates,
			resolution: "same-file names and self-methods only",
			minIntermediates: APOSD_THRESHOLDS.passThroughIntermediates,
		},
	};
}

export function passThroughVariables(file: AposdFile): VariableAnalysis {
	const pure = pureHops(file);
	const reached = reachedKeys(file, pure);
	const counts = ownerCounts(file);
	const minimum = APOSD_THRESHOLDS.passThroughIntermediates;
	const deepMinimum = APOSD_THRESHOLDS.passThroughDeepIntermediates;
	const memo = new Map<string, Best>();
	const findings: Finding[] = [];
	let unconfirmed = 0;
	for (const root of pure.filter((hop) => !reached.has(`${hop.fn.index}:${hop.param}`))) {
		const best = explore(file, root, { stack: new Set(), memo, steps: 0 });
		const deep = best.deepest !== null && best.deepest.length - 1 >= deepMinimum;
		if (best.used !== null && best.used.length - 1 >= minimum)
			findings.push(variableFinding(file, root, best.used, counts, "shortest"));
		else if (deep && best.deepest !== null)
			findings.push(variableFinding(file, root, best.deepest, counts, "deepest-site"));
		else if (best.unresolvedHops >= minimum) unconfirmed += 1;
	}
	return { findings, unconfirmed };
}
