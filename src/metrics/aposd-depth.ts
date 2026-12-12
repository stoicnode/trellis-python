/** Interface cost versus implementation mass per class and module (APOSD "shallow module"). */
import type { Finding, Range } from "../contract/index.ts";
import type { CallableFact } from "../python/aposd-facts.ts";
import { isDunder } from "../python/aposd-forward.ts";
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
	/** Public methods that are not dunders, stubs or property-like. */
	behaviorMethods: number;
	/** Every base is `object` or `Generic[...]`: the class chose its own interface. */
	standalone: boolean;
	/** Some workspace class names this class as a base. */
	subclassed: boolean;
}

interface UnitTraits {
	interfaceBase: boolean;
	behaviorMethods: number;
	standalone: boolean;
	subclassed: boolean;
}

const NO_TRAITS: UnitTraits = {
	interfaceBase: false,
	behaviorMethods: 0,
	standalone: false,
	subclassed: false,
};

const STANDALONE_BASE = /^(?:object|(?:[A-Za-z_][A-Za-z0-9_]*\.)*Generic(?:\[.*\])?)$/s;

function propertyLike(fn: CallableFact): boolean {
	return fn.decorators.some(
		(d) =>
			d === "property" || d.endsWith("property") || d.endsWith(".setter") || d.endsWith(".deleter"),
	);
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
	traits: UnitTraits = NO_TRAITS,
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
		...traits,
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
				{
					interfaceBase: isDataClass(cls) || inheritsInterface(index, { file, cls }),
					behaviorMethods: members.filter(
						(fn) => fn.isPublic && !isDunder(fn.name) && !fn.stub && !propertyLike(fn),
					).length,
					standalone:
						cls.metaclass === null && cls.bases.every((base) => STANDALONE_BASE.test(base)),
					subclassed: index.hasSubclass(cls.name),
				},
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
		unit.stubShare < MAX_STUB_SHARE &&
		unit.kind === "class" &&
		unit.behaviorMethods >= APOSD_THRESHOLDS.depthMinMethods &&
		unit.standalone &&
		!unit.subclassed &&
		unit.ratio <= APOSD_THRESHOLDS.depthMaxRatio
	);
}

const byRatio = (a: DepthUnit, b: DepthUnit): number =>
	(a.ratio ?? 0) - (b.ratio ?? 0) ||
	(a.file.file.path < b.file.file.path ? -1 : a.file.file.path > b.file.file.path ? 1 : 0) ||
	(a.ownerKey < b.ownerKey ? -1 : a.ownerKey > b.ownerKey ? 1 : 0);

/**
 * Standalone, unsubclassed classes with at least three behaviour methods whose body is no more
 * than 1.25 times their interface cost. Absolute: no rank, no minimum population. Modules and
 * data-only classes never qualify.
 */
export function shallowUnits(units: readonly DepthUnit[]): DepthUnit[] {
	return units.filter(eligible).sort(byRatio);
}

export function shallowFindings(units: readonly DepthUnit[]): Finding[] {
	const selected = shallowUnits(units);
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
				behaviorMethods: u.behaviorMethods,
				minMethods: APOSD_THRESHOLDS.depthMinMethods,
				maxRatio: APOSD_THRESHOLDS.depthMaxRatio,
				advisoryOnly: "depth flags candidates; length is never penalised",
			},
		};
	});
}
