/** Roles that make a forwarding body an abstraction of its own, so it is not a pass-through method. */
import type { CallableFact } from "../python/aposd-facts.ts";
import { ancestorDeclaresStub, type ClassIndex } from "./aposd-bases.ts";
import type { AposdFile } from "./aposd-types.ts";

export const FORWARD_ROLES = [
	"slot-implementation",
	"private-class-factory",
	"container-operation",
] as const;

type ForwardRole = (typeof FORWARD_ROLES)[number];

/** Methods of list, dict, set and deque only; collaborator verbs (`set`, `start`, `close`) are excluded. */
const CONTAINER_METHODS = new Set([
	"append",
	"appendleft",
	"extend",
	"insert",
	"pop",
	"popleft",
	"popitem",
	"remove",
	"discard",
	"add",
	"clear",
	"copy",
	"get",
	"setdefault",
	"update",
	"keys",
	"values",
	"items",
	"index",
	"count",
]);

function implementsSlot(file: AposdFile, fn: CallableFact, index: ClassIndex): boolean {
	if (fn.classIndex === null || fn.forward?.delegateKind !== "function") return false;
	const cls = file.facts.classes[fn.classIndex];
	return cls !== undefined && ancestorDeclaresStub(index, { file, cls }, fn.name);
}

function buildsPrivateClass(file: AposdFile, fn: CallableFact): boolean {
	const forward = fn.forward;
	if (fn.classIndex !== null || forward?.delegateKind !== "function") return false;
	return file.facts.classes.some(
		(cls) =>
			cls.ownerKey === `class:${cls.name}` &&
			cls.parentCallable === null &&
			cls.name === forward.target &&
			cls.name.startsWith("_"),
	);
}

/** A domain-named call of a container method on a private attribute the class fills with a container. */
function namesContainerOperation(file: AposdFile, fn: CallableFact): boolean {
	const forward = fn.forward;
	if (forward?.delegateKind !== "self-attribute" || forward.delegate === null) return false;
	if (fn.classIndex === null) return false;
	const parts = forward.delegate.split(".");
	const attribute = parts[1] ?? "";
	const method = forward.target.split(".").at(-1) ?? "";
	const cls = file.facts.classes[fn.classIndex];
	return (
		parts.length === 2 &&
		attribute.startsWith("_") &&
		CONTAINER_METHODS.has(method) &&
		fn.name !== method &&
		cls !== undefined &&
		(attribute === "__dict__" || cls.containerAttributes.includes(attribute))
	);
}

/** The first role that exempts a forwarding callable, or null when it stays a pass-through. */
export function forwardRole(
	file: AposdFile,
	fn: CallableFact,
	index: ClassIndex,
): ForwardRole | null {
	if (fn.forward === null) return null;
	if (implementsSlot(file, fn, index)) return "slot-implementation";
	if (buildsPrivateClass(file, fn)) return "private-class-factory";
	if (namesContainerOperation(file, fn)) return "container-operation";
	return null;
}
