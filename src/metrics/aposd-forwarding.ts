/** Pass-through methods, forwarding classes and trivial accessors (APOSD "pass-through method"). */
import type { Finding } from "../contract/index.ts";
import type { CallableFact, ClassFact } from "../python/aposd-facts.ts";
import { isPropertyAccessor } from "../python/aposd-forward.ts";
import { ancestorDefines, type ClassIndex } from "./aposd-bases.ts";
import { FORWARD_ROLES, forwardRole } from "./aposd-forward-roles.ts";
import {
	APOSD_THRESHOLDS,
	type AposdFile,
	baseFacts,
	ownerCounts,
	ownerFacts,
} from "./aposd-types.ts";

function isDunder(name: string): boolean {
	return name.startsWith("__") && name.endsWith("__");
}

function publicMethods(file: AposdFile, cls: ClassFact): CallableFact[] {
	return file.facts.callables.filter(
		(fn) =>
			fn.classIndex === cls.index &&
			fn.parentCallable === null &&
			fn.isPublic &&
			!isDunder(fn.name),
	);
}

/** Whether a class in this file that `cls` names as a base defines a method called `name`. */
function localBaseDefines(file: AposdFile, cls: ClassFact | undefined, name: string): boolean {
	if (cls === undefined) return false;
	const bases = new Set(cls.bases);
	return file.facts.classes
		.filter((other) => bases.has(other.name))
		.some((other) =>
			file.facts.callables.some((fn) => fn.classIndex === other.index && fn.name === name),
		);
}

function methodFinding(
	file: AposdFile,
	fn: CallableFact,
	counts: ReadonlyMap<string, number>,
	index: ClassIndex,
): Finding {
	const forward = fn.forward;
	const cls = fn.classIndex === null ? undefined : file.facts.classes[fn.classIndex];
	return {
		kind: "aposd.pass-through-method",
		path: file.file.path,
		range: fn.range,
		summary: `${fn.name} only forwards its parameters to ${forward?.target ?? "another call"}; it adds no behavior of its own`,
		facts: {
			...baseFacts(file),
			...ownerFacts(fn.ownerKey, counts),
			name: fn.name,
			target: forward?.target ?? null,
			delegate: forward?.delegate ?? null,
			delegateKind: forward?.delegateKind ?? null,
			addsDefaults: forward?.addsDefaults ?? false,
			public: fn.isPublic,
			classBases: cls?.bases ?? [],
			decorators: fn.decorators,
			overridesLocalBase: localBaseDefines(file, cls, fn.name),
			overridesWorkspaceBase: cls !== undefined && ancestorDefines(index, { file, cls }, fn.name),
			externalBases: cls === undefined ? [] : index.ancestry({ file, cls }).external,
			targetIsLocalClass: file.facts.classes.some((c) => c.name === forward?.target),
			exemptions: `dunder methods, decorated callables, bare zero-parameter calls and role exemptions (${FORWARD_ROLES.join(", ")}) are skipped`,
		},
	};
}

function classFinding(
	file: AposdFile,
	cls: ClassFact,
	forwarders: readonly CallableFact[],
	methods: number,
	dominant: { delegate: string; count: number },
	counts: ReadonlyMap<string, number>,
): Finding {
	return {
		kind: "aposd.pass-through-class",
		path: file.file.path,
		range: cls.range,
		summary: `${cls.name} forwards ${dominant.count} of ${methods} public methods unchanged to ${dominant.delegate}`,
		facts: {
			...baseFacts(file),
			...ownerFacts(cls.ownerKey, counts),
			forwarders: forwarders.map((fn) => fn.name),
			publicMethods: methods,
			dominantDelegate: dominant.delegate,
			dominantDelegateCount: dominant.count,
			delegateForwarders: forwarders
				.filter(
					(fn) =>
						fn.forward?.delegateKind === "self-attribute" &&
						fn.forward.delegate === dominant.delegate,
				)
				.map((fn) => fn.name),
			minDelegateForwarders: APOSD_THRESHOLDS.classDelegateForwarders,
		},
	};
}

function accessorFinding(
	file: AposdFile,
	cls: ClassFact,
	pairs: readonly string[],
	counts: ReadonlyMap<string, number>,
): Finding {
	return {
		kind: "aposd.trivial-accessors",
		path: file.file.path,
		range: cls.range,
		summary: `${cls.name} has ${pairs.length} property getter/setter pairs that only read and assign one attribute`,
		facts: {
			...baseFacts(file),
			...ownerFacts(cls.ownerKey, counts),
			properties: pairs,
			minPairs: APOSD_THRESHOLDS.accessorPairs,
		},
	};
}

function dominantDelegate(forwarders: readonly CallableFact[]) {
	const tally = new Map<string, number>();
	for (const fn of forwarders)
		if (fn.forward?.delegateKind === "self-attribute" && fn.forward.delegate !== null)
			tally.set(fn.forward.delegate, (tally.get(fn.forward.delegate) ?? 0) + 1);
	const [top] = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	return top === undefined ? null : { delegate: top[0], count: top[1] };
}

function classLevelFindings(
	file: AposdFile,
	cls: ClassFact,
	counts: ReadonlyMap<string, number>,
): Finding[] {
	const findings: Finding[] = [];
	const methods = publicMethods(file, cls);
	const forwarders = methods.filter((fn) => fn.forward !== null);
	const dominant = dominantDelegate(forwarders);
	if (dominant !== null && dominant.count >= APOSD_THRESHOLDS.classDelegateForwarders)
		findings.push(classFinding(file, cls, forwarders, methods.length, dominant, counts));
	const pairs = accessorPairs(file.facts.callables.filter((fn) => fn.classIndex === cls.index));
	if (pairs.length >= APOSD_THRESHOLDS.accessorPairs)
		findings.push(accessorFinding(file, cls, pairs, counts));
	return findings;
}

/** Property names that have both a trivial getter and a trivial setter on one attribute. */
function accessorPairs(members: readonly CallableFact[]): string[] {
	const getters = new Map<string, string>();
	for (const fn of members)
		if (isPropertyAccessor(fn.accessor) && fn.accessor.kind === "getter")
			getters.set(fn.accessor.property, fn.accessor.attribute);
	const pairs = members.flatMap((fn) =>
		isPropertyAccessor(fn.accessor) &&
		fn.accessor.kind === "setter" &&
		getters.get(fn.accessor.property) === fn.accessor.attribute
			? [fn.accessor.property]
			: [],
	);
	return [...new Set(pairs)].sort();
}

export function forwardingFindings(file: AposdFile, index: ClassIndex): Finding[] {
	const counts = ownerCounts(file);
	return [
		...file.facts.callables
			.filter((fn) => fn.forward !== null && forwardRole(file, fn, index) === null)
			.map((fn) => methodFinding(file, fn, counts, index)),
		...file.facts.classes.flatMap((cls) => classLevelFindings(file, cls, counts)),
	];
}
