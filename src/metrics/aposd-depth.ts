/** Interface cost versus implementation mass per class and module: the depth census behind `aposd.depth.units`. */
import type { Range } from "../contract/index.ts";
import type { CallableFact } from "../python/aposd-facts.ts";
import type { AposdFile } from "./aposd-types.ts";

export interface DepthUnit {
	file: AposdFile;
	kind: "class" | "module";
	name: string;
	range: Range;
	callables: number;
	requiredParams: number;
	optionalParams: number;
	attributes: number;
	interfaceCost: number;
	body: number;
	ratio: number | null;
}

function costOf(fns: readonly CallableFact[]) {
	let requiredParams = 0;
	let optionalParams = 0;
	const raised = new Set<string>();
	for (const fn of fns) {
		for (const name of fn.raised) raised.add(name);
		const skip = fn.classIndex !== null && !fn.decorators.includes("staticmethod") ? 1 : 0;
		for (const param of fn.params.slice(skip)) {
			if (param.hasDefault || param.kind === "var-positional" || param.kind === "var-keyword")
				optionalParams += 1;
			else requiredParams += 1;
		}
	}
	return { requiredParams, optionalParams, exceptions: raised.size };
}

function unit(
	file: AposdFile,
	kind: DepthUnit["kind"],
	name: string,
	range: Range,
	publicFns: readonly CallableFact[],
	bodyFns: readonly CallableFact[],
	attributes: number,
): DepthUnit {
	const { exceptions, ...cost } = costOf(publicFns);
	const interfaceCost =
		publicFns.length + cost.requiredParams + cost.optionalParams / 2 + attributes + exceptions;
	const body = bodyFns.reduce((sum, fn) => sum + fn.sloc, 0);
	return {
		file,
		kind,
		name,
		range,
		callables: publicFns.length,
		...cost,
		attributes,
		interfaceCost,
		body,
		ratio: interfaceCost === 0 ? null : body / interfaceCost,
	};
}

export function depthUnits(file: AposdFile): DepthUnit[] {
	const units: DepthUnit[] = [];
	const { callables, classes } = file.facts;
	for (const cls of classes) {
		if (!cls.isPublic || cls.parentCallable !== null) continue;
		const members = callables.filter(
			(fn) => fn.classIndex === cls.index && fn.parentCallable === null,
		);
		units.push(
			unit(
				file,
				"class",
				cls.name,
				cls.range,
				members.filter((fn) => fn.isPublic),
				members,
				cls.attributes.length,
			),
		);
	}
	const top = callables.filter((fn) => fn.classIndex === null && fn.parentCallable === null);
	const publicTop = top.filter((fn) => fn.isPublic);
	if (publicTop.length > 0) {
		const last = file.file.lines.total;
		units.push(
			unit(
				file,
				"module",
				file.file.path,
				{ start: { line: 1 }, end: { line: Math.max(1, last) } },
				publicTop,
				top,
				0,
			),
		);
	}
	return units;
}
