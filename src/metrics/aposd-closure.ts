/** Decisions hidden behind a class: its own methods plus the private helpers and classes they name. */
import type { CallableFact, ClassFact } from "../python/aposd-facts.ts";
import { type AposdFile, methodsOf } from "./aposd-types.ts";

interface Helpers {
	functions: Map<string, CallableFact>;
	classes: Map<string, ClassFact>;
}

function helpersOf(file: AposdFile, cls: ClassFact): Helpers {
	const { callables, classes } = file.facts;
	return {
		functions: new Map(
			callables
				.filter((fn) => fn.classIndex === null && fn.parentCallable === null)
				.filter((fn) => fn.name.startsWith("_"))
				.map((fn) => [fn.name, fn] as const),
		),
		classes: new Map(
			classes
				.filter((c) => c.parentCallable === null && c.name.startsWith("_") && c !== cls)
				.map((c) => [c.name, c] as const),
		),
	};
}

/** Callables a body reaches by naming a private module function or private class. */
function reached(file: AposdFile, helpers: Helpers, fn: CallableFact): CallableFact[] {
	return fn.refs.flatMap((name) => {
		const helper = helpers.functions.get(name);
		const owner = helpers.classes.get(name);
		return [
			...(helper === undefined ? [] : [helper]),
			...(owner === undefined ? [] : methodsOf(file, owner)),
		];
	});
}

/** The class's methods plus everything they reach through private module functions and classes. */
export function closureOf(file: AposdFile, cls: ClassFact): CallableFact[] {
	const helpers = helpersOf(file, cls);
	const seen = new Set<CallableFact>(methodsOf(file, cls));
	const queue = [...seen];
	for (let next = queue.shift(); next !== undefined; next = queue.shift())
		for (const item of reached(file, helpers, next))
			if (!seen.has(item)) {
				seen.add(item);
				queue.push(item);
			}
	return [...seen];
}

export const decisionsOf = (fns: readonly CallableFact[]): number =>
	fns.reduce((sum, fn) => sum + fn.decisions, 0);
