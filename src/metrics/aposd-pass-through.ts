/** Pass-through methods of one class: forwards, mirrors, proxy reads and paired accessors. */
import type { AccessorFact, CallableFact, ClassFact } from "../python/aposd-facts.ts";
import { isDunder } from "../python/aposd-forward.ts";
import { APOSD_THRESHOLDS, type AposdFile, lastSegment } from "./aposd-types.ts";

export type PassThroughForm = "PT1" | "PT2" | "PT3" | "PT4";

export interface PassThrough {
	fn: CallableFact;
	form: PassThroughForm;
	/** The call made has the method's own name. */
	sameName: boolean;
	superCall: boolean;
}

export interface ClassScope {
	file: AposdFile;
	cls: ClassFact;
	/** Every method defined directly in the class body. */
	members: CallableFact[];
	/** Public, non-dunder, non-stub methods, properties included: the interface callers learn. */
	interface: CallableFact[];
	standalone: boolean;
	record: boolean;
	conformer: boolean;
	/** A non-record class decorator or `__getattr__` rewrites the class; what it shows is not what it is. */
	opaque: boolean;
	/** Only static and class methods, no instance state: a bag of functions, not an object. */
	namespace: boolean;
}

const RECORD_DECORATOR =
	/(?:^|\.)dataclass$|^(?:attr\.|attrs\.)?(?:s|attrs|define|frozen|mutable)$/;

export function isRecord(cls: ClassFact): boolean {
	return cls.decorators.some((decorator) => RECORD_DECORATOR.test(decorator));
}

const isSetterLike = (fn: CallableFact): boolean =>
	fn.decorators.some((d) => d === `${fn.name}.setter` || d === `${fn.name}.deleter`);

/**
 * The public non-dunder non-stub methods callers learn. A property is one member: its setter and
 * deleter are not counted again.
 */
export function interfaceOf(members: readonly CallableFact[]): CallableFact[] {
	return members.filter((fn) => fn.isPublic && !isDunder(fn.name) && !fn.stub && !isSetterLike(fn));
}

/** Whether a class decorator other than a record decorator, or an attribute hook, makes the class opaque. */
export function isOpaque(cls: ClassFact, members: readonly CallableFact[]): boolean {
	return (
		cls.decorators.some((decorator) => !RECORD_DECORATOR.test(decorator)) ||
		members.some((fn) => fn.name === "__getattr__" || fn.name === "__getattribute__")
	);
}

/** Every non-dunder method is a static or class method. */
export function isNamespace(members: readonly CallableFact[]): boolean {
	const named = members.filter((fn) => !isDunder(fn.name));
	return (
		named.length > 0 &&
		named.every((fn) => fn.decorators.some((d) => d === "staticmethod" || d === "classmethod"))
	);
}

/** An in-file class any `__init__` assignment of a held attribute built it from: a facade over its own engine. */
function builtFromOwnEngine(scope: ClassScope, attribute: string): boolean {
	return scope.cls.attributeOrigins.some(
		(origin) =>
			origin.attribute === attribute &&
			origin.kind === "call" &&
			origin.callee !== null &&
			scope.file.facts.classes.some(
				(cls) => cls.name === lastSegment(origin.callee ?? "") && cls.parentCallable === null,
			),
	);
}

/** A held attribute that is plain stored state: not a property or method of the class itself. */
export function storedAttribute(scope: ClassScope, attribute: string): boolean {
	return (
		!builtFromOwnEngine(scope, attribute) && !scope.members.some((fn) => fn.name === attribute)
	);
}

export function definedInFile(file: AposdFile, name: string): boolean {
	return (
		file.facts.callables.some((fn) => fn.name === name && fn.classIndex === null) ||
		file.facts.classes.some((cls) => cls.name === name)
	);
}

function strictForward(scope: ClassScope, fn: CallableFact): PassThrough | null {
	const forward = fn.forward;
	if (forward === null) return null;
	const receiver = fn.params[0]?.name;
	let counts = false;
	if (forward.delegateKind === "super") counts = true;
	else if (forward.delegateKind === "self-attribute") {
		const attribute = (forward.delegate ?? "").split(".")[1] ?? "";
		counts = storedAttribute(scope, attribute);
	} else if (forward.delegateKind === "other") counts = forward.delegate !== receiver;
	else counts = !definedInFile(scope.file, forward.target);
	if (!counts) return null;
	return {
		fn,
		form: "PT1",
		sameName: lastSegment(forward.target) === fn.name,
		superCall: forward.delegateKind === "super",
	};
}

function accessorForm(
	accessor: AccessorFact,
	getters: ReadonlySet<string>,
	setters: ReadonlySet<string>,
): PassThroughForm | null {
	if (accessor.kind === "proxy") return "PT3";
	const mate = accessor.kind === "getter" ? setters : getters;
	return mate.has(accessor.attribute) ? "PT4" : null;
}

function accessorForms(scope: ClassScope): Map<CallableFact, PassThrough> {
	const found = new Map<CallableFact, PassThrough>();
	const withKind = (kind: AccessorFact["kind"]): Set<string> =>
		new Set(
			scope.members.flatMap((fn) =>
				fn.isPublic && fn.accessor?.kind === kind ? [fn.accessor.attribute] : [],
			),
		);
	const getters = withKind("getter");
	const setters = withKind("setter");
	for (const fn of scope.interface) {
		const form = fn.accessor === null ? null : accessorForm(fn.accessor, getters, setters);
		if (form !== null) found.set(fn, { fn, form, sameName: false, superCall: false });
	}
	return found;
}

function classify(scope: ClassScope, fn: CallableFact, accessors: Map<CallableFact, PassThrough>) {
	const strict = strictForward(scope, fn);
	if (strict !== null) return strict;
	const mirror = fn.mirror;
	if (mirror !== null && (mirror.attribute === null || storedAttribute(scope, mirror.attribute)))
		return {
			fn,
			form: "PT2" as const,
			sameName: true,
			superCall: mirror.target === "super",
		};
	return accessors.get(fn) ?? null;
}

const isForward = (pt: PassThrough): boolean => pt.form === "PT1" || pt.form === "PT2";

/** Accessor pairs count only across enough distinct attributes; one pair is just a field. */
function enoughAttributes(found: readonly PassThrough[]): PassThrough[] {
	const pairs = found.filter((pt) => pt.form === "PT4");
	const attributes = new Set(pairs.map((pt) => pt.fn.accessor?.attribute));
	return attributes.size >= APOSD_THRESHOLDS.shallowAccessorAttributes
		? [...found]
		: found.filter((pt) => pt.form !== "PT4");
}

/** The pass-through methods of a class after the role restrictions (external base, record, conformer). */
export function passThroughMethods(scope: ClassScope): PassThrough[] {
	const accessors = accessorForms(scope);
	const found = scope.interface
		.map((fn) => classify(scope, fn, accessors))
		.filter((pt): pt is PassThrough => pt !== null)
		.filter((pt) => scope.standalone || pt.superCall)
		.filter((pt) => !scope.record || isForward(pt))
		.filter((pt) => !scope.conformer || (isForward(pt) && pt.sameName));
	return enoughAttributes(found);
}
