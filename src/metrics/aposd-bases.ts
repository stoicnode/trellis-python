/** Workspace-wide class lookup by name: base classes resolved across files, honestly partial. */
import type { CallableFact, ClassFact } from "../python/aposd-facts.ts";
import type { AposdFile } from "./aposd-types.ts";

export interface ClassRef {
	file: AposdFile;
	cls: ClassFact;
}

const INTERFACE_BASE = /(?:^|\.)(?:ABC|Protocol|ABCMeta)(?:\[|$)/;
const ENUM_BASE = /(?:^|\.)(?:Enum|IntEnum|StrEnum|Flag|IntFlag|NamedTuple|TypedDict)(?:\[|$)/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const STUB_SHARE = 0.5;

/** Last dotted segment of a base expression, without subscripts: `a.b.Base[T]` → `Base`. */
export function baseName(base: string): string {
	return (base.split("[")[0] ?? base).split(".").at(-1) ?? base;
}

export class ClassIndex {
	private readonly byName = new Map<string, ClassRef[]>();
	private readonly subclassed = new Set<string>();

	constructor(files: readonly AposdFile[]) {
		for (const file of files)
			for (const cls of file.facts.classes) {
				const list = this.byName.get(cls.name) ?? [];
				list.push({ file, cls });
				this.byName.set(cls.name, list);
				for (const base of cls.bases) {
					const name = baseName(base);
					if (IDENTIFIER.test(name)) this.subclassed.add(name);
				}
			}
	}

	/** Whether any workspace class names `name` as a base (name-based, so conservative). */
	hasSubclass(name: string): boolean {
		return this.subclassed.has(name);
	}

	/** The one class a base expression names in this workspace, or null when external or ambiguous. */
	resolve(base: string): ClassRef | null {
		const matches = this.byName.get(baseName(base)) ?? [];
		return matches.length === 1 ? (matches[0] ?? null) : null;
	}

	/** Resolved ancestors (transitive, cycle-safe) and the base names that stayed unresolved. */
	ancestry(ref: ClassRef): { resolved: ClassRef[]; external: string[] } {
		const resolved: ClassRef[] = [];
		const external = new Set<string>();
		const seen = new Set<ClassRef>();
		const isSelf = (other: ClassRef): boolean => other.cls === ref.cls && other.file === ref.file;
		const queue = [ref];
		for (let next = queue.shift(); next !== undefined; next = queue.shift())
			for (const base of next.cls.bases) {
				const found = this.resolve(base);
				if (found === null || isSelf(found)) external.add(base);
				else if (!seen.has(found)) {
					seen.add(found);
					resolved.push(found);
					queue.push(found);
				}
			}
		return { resolved, external: [...external].sort() };
	}
}

function methodsOf(ref: ClassRef): CallableFact[] {
	return ref.file.facts.callables.filter(
		(fn) => fn.classIndex === ref.cls.index && fn.parentCallable === null,
	);
}

/** Whether a class is an interface by declaration (ABC/Protocol) or by body (mostly stubs). */
export function isInterfaceClass(ref: ClassRef): boolean {
	if (ref.cls.bases.some((base) => INTERFACE_BASE.test(base))) return true;
	if (ref.cls.metaclass !== null && INTERFACE_BASE.test(ref.cls.metaclass)) return true;
	const publicMethods = methodsOf(ref).filter((fn) => fn.isPublic);
	return (
		publicMethods.length > 0 &&
		publicMethods.filter((fn) => fn.stub).length / publicMethods.length >= STUB_SHARE
	);
}

/** Whether the class is data by declaration (Enum, NamedTuple, TypedDict). */
export function isDataClass(cls: ClassFact): boolean {
	return cls.bases.some((base) => ENUM_BASE.test(base));
}

/** The interface-ness of a class including everything it inherits from inside the workspace. */
export function inheritsInterface(index: ClassIndex, ref: ClassRef): boolean {
	return isInterfaceClass(ref) || index.ancestry(ref).resolved.some(isInterfaceClass);
}

/** Whether any workspace ancestor defines a method called `name`. */
export function ancestorDefines(index: ClassIndex, ref: ClassRef, name: string): boolean {
	return index
		.ancestry(ref)
		.resolved.some((ancestor) => methodsOf(ancestor).some((fn) => fn.name === name));
}

const OVERLOAD = /^(?:typing\.)?overload$/;

/**
 * Whether the nearest workspace ancestor (breadth-first) that defines `name` declares it only as
 * stubs (an abstract slot); `@overload` signatures are ignored, so an overloaded concrete method
 * is not a slot.
 */
export function ancestorDeclaresStub(index: ClassIndex, ref: ClassRef, name: string): boolean {
	for (const ancestor of index.ancestry(ref).resolved) {
		const defs = methodsOf(ancestor).filter(
			(fn) => fn.name === name && !fn.decorators.some((d) => OVERLOAD.test(d)),
		);
		if (defs.length > 0) return defs.every((fn) => fn.stub);
	}
	return false;
}
