/** Pass-through variables: a parameter that is only handed down a chain of resolved calls. */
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

interface Best {
	/** Longest chain of pure hops ending where the value is actually read. */
	used: Hop[] | null;
	/** Longest run of pure hops that ends in a call that cannot be resolved. */
	unresolvedHops: number;
}

function explorePass(
	file: AposdFile,
	hop: Hop,
	site: PassSite,
	stack: Set<string>,
	memo: Map<string, Best>,
): Best | null {
	const callee = resolveCallee(file, hop.fn, site);
	const param = callee === null ? null : calleeParam(callee, site);
	if (callee === null || param === null) return null;
	return explore(file, { fn: callee, param }, stack, memo);
}

/** Fold one pass destination (null = unresolved) into the best chain from `hop`. */
function absorb(best: Best, hop: Hop, sub: Best | null): void {
	if (sub === null) {
		best.unresolvedHops = Math.max(best.unresolvedHops, 1);
		return;
	}
	if (sub.used !== null && (best.used === null || sub.used.length + 1 > best.used.length))
		best.used = [hop, ...sub.used];
	if (sub.unresolvedHops > 0)
		best.unresolvedHops = Math.max(best.unresolvedHops, sub.unresolvedHops + 1);
}

/** Best chain from one parameter, memoized per (function, parameter) so shared callees cost once. */
function explore(file: AposdFile, hop: Hop, stack: Set<string>, memo: Map<string, Best>): Best {
	const key = `${hop.fn.index}:${hop.param}`;
	const known = memo.get(key);
	if (known !== undefined) return known;
	const use = hop.fn.paramUses.find((candidate) => candidate.param === hop.param);
	if (use === undefined || stack.has(key)) return { used: null, unresolvedHops: 0 };
	if (!isPure(hop.fn, hop.param))
		return { used: use.otherUses > 0 ? [hop] : null, unresolvedHops: 0 };
	stack.add(key);
	const best: Best = { used: null, unresolvedHops: 0 };
	for (const site of use.passes) absorb(best, hop, explorePass(file, hop, site, stack, memo));
	stack.delete(key);
	memo.set(key, best);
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

/** Pure parameters that another pure parameter is handed to: never chain roots. */
function reachedKeys(file: AposdFile, pure: readonly Hop[]): Set<string> {
	const reached = new Set<string>();
	for (const hop of pure) {
		const use = hop.fn.paramUses.find((candidate) => candidate.param === hop.param);
		for (const site of use?.passes ?? []) {
			const callee = resolveCallee(file, hop.fn, site);
			const param = callee === null ? null : calleeParam(callee, site);
			if (callee !== null && param !== null && isPure(callee, param))
				reached.add(`${callee.index}:${param}`);
		}
	}
	return reached;
}

function variableFinding(
	file: AposdFile,
	root: Hop,
	chain: Hop[],
	counts: Map<string, number>,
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
			})),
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
	const memo = new Map<string, Best>();
	const findings: Finding[] = [];
	let unconfirmed = 0;
	for (const root of pure.filter((hop) => !reached.has(`${hop.fn.index}:${hop.param}`))) {
		const best = explore(file, root, new Set(), memo);
		if (best.used !== null && best.used.length - 1 >= minimum)
			findings.push(variableFinding(file, root, best.used, counts));
		else if (best.unresolvedHops >= minimum) unconfirmed += 1;
	}
	return { findings, unconfirmed };
}
