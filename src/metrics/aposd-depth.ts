/** Interface cost versus implementation mass per class and module (APOSD "shallow module"). */
import type { Finding, Range } from "../contract/index.ts";
import type { CallableFact } from "../python/aposd-facts.ts";
import { type ClassIndex, inheritsInterface, isDataClass } from "./aposd-bases.ts";
import {
	APOSD_THRESHOLDS,
	type AposdFile,
	baseFacts,
	ownerCounts,
	ownerFacts,
} from "./aposd-types.ts";

export interface DepthUnit {
	file: AposdFile;
	kind: "class" | "module";
	name: string;
	ownerKey: string;
	range: Range;
	callables: number;
	requiredParams: number;
	optionalParams: number;
	attributes: number;
	exceptions: number;
	interfaceCost: number;
	body: number;
	ratio: number | null;
	/** Share of public callables that are stubs; interfaces have no body by design. */
	stubShare: number;
	/** An interface by declaration or inheritance, or a data class (Enum, TypedDict, NamedTuple): no body by design. */
	interfaceBase: boolean;
}

const MAX_STUB_SHARE = 0.5;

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
	ownerKey: string,
	range: Range,
	publicFns: readonly CallableFact[],
	bodyFns: readonly CallableFact[],
	attributes: number,
	interfaceBase = false,
): DepthUnit {
	const cost = costOf(publicFns);
	const interfaceCost =
		publicFns.length + cost.requiredParams + cost.optionalParams / 2 + attributes + cost.exceptions;
	const body = bodyFns.reduce((sum, fn) => sum + fn.sloc, 0);
	return {
		file,
		kind,
		name,
		ownerKey,
		range,
		callables: publicFns.length,
		...cost,
		attributes,
		interfaceCost,
		body,
		ratio: interfaceCost === 0 ? null : body / interfaceCost,
		stubShare:
			publicFns.length === 0 ? 0 : publicFns.filter((fn) => fn.stub).length / publicFns.length,
		interfaceBase,
	};
}

export function depthUnits(file: AposdFile, index: ClassIndex): DepthUnit[] {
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
				cls.ownerKey,
				cls.range,
				members.filter((fn) => fn.isPublic),
				members,
				cls.attributes.length,
				isDataClass(cls) || inheritsInterface(index, { file, cls }),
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
				"module",
				{ start: { line: 1 }, end: { line: Math.max(1, last) } },
				publicTop,
				top,
				0,
			),
		);
	}
	return units;
}

function eligible(unit: DepthUnit): boolean {
	return (
		unit.interfaceCost >= APOSD_THRESHOLDS.depthMinInterface &&
		unit.callables > 0 &&
		unit.body > 0 &&
		unit.ratio !== null &&
		!unit.interfaceBase &&
		unit.stubShare < MAX_STUB_SHARE
	);
}

const byRatio = (a: DepthUnit, b: DepthUnit): number =>
	(a.ratio ?? 0) - (b.ratio ?? 0) ||
	(a.file.file.path < b.file.file.path ? -1 : a.file.file.path > b.file.file.path ? 1 : 0) ||
	(a.ownerKey < b.ownerKey ? -1 : a.ownerKey > b.ownerKey ? 1 : 0);

/**
 * The lowest decile (nearest rank, never more units than the rank) of units with a real
 * interface and a real body. Data-only classes (no public callable or no body) never qualify.
 */
export function shallowUnits(units: readonly DepthUnit[]): DepthUnit[] {
	const population = units.filter(eligible).sort(byRatio);
	if (population.length < APOSD_THRESHOLDS.depthMinPopulation) return [];
	return population.slice(0, Math.ceil(population.length * APOSD_THRESHOLDS.depthDecile));
}

export function shallowFindings(units: readonly DepthUnit[]): Finding[] {
	const selected = shallowUnits(units);
	const cutoff = selected.at(-1)?.ratio ?? null;
	const counts = new Map<AposdFile, Map<string, number>>();
	return selected.map((u) => {
		const owners = counts.get(u.file) ?? ownerCounts(u.file);
		counts.set(u.file, owners);
		return {
			kind: "aposd.shallow-module",
			path: u.file.file.path,
			range: u.range,
			summary: `${u.kind} ${u.name} exposes interface cost ${u.interfaceCost} over ${u.body} executable lines (ratio ${(u.ratio as number).toFixed(2)})`,
			facts: {
				...baseFacts(u.file),
				...ownerFacts(u.ownerKey, owners),
				unitKind: u.kind,
				interfaceCost: u.interfaceCost,
				publicCallables: u.callables,
				requiredParams: u.requiredParams,
				optionalParams: u.optionalParams,
				publicAttributes: u.attributes,
				raisedExceptionTypes: u.exceptions,
				bodySloc: u.body,
				stubShare: u.stubShare,
				ratio: u.ratio,
				decileCutoff: cutoff,
				advisoryOnly: "depth ranks candidates; length is never penalised",
			},
		};
	});
}
