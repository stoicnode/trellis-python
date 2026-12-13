/** Forwarding bodies, trivial accessors and call-target references from the Lezer tree. */
import type { AccessorFact, CalleeRef, ForwardFact, ParamFact } from "./aposd-fact-types.ts";
import { type ArgEntry, child, parseArgs, slice } from "./aposd-syntax.ts";
import type { Node } from "./tree.ts";

const TRANSPARENT_DECORATORS = new Set(["staticmethod", "classmethod", "property"]);

export const BUILTINS = new Set([
	"print",
	"len",
	"str",
	"int",
	"float",
	"bool",
	"list",
	"dict",
	"set",
	"tuple",
	"repr",
	"isinstance",
	"sorted",
	"open",
	"iter",
	"next",
	"sum",
	"min",
	"max",
	"abs",
	"any",
	"all",
	"type",
	"id",
	"hash",
	"bytes",
	"format",
]);

/** A decorator that leaves the body's meaning alone (setters included). */
export function isTransparentDecorator(decorator: string): boolean {
	return TRANSPARENT_DECORATORS.has(decorator) || decorator.endsWith(".setter");
}

export function isDunder(name: string): boolean {
	return name.startsWith("__") && name.endsWith("__");
}

/** `self.<attr>` → attr, when `receiver` is the method's first parameter. */
export function selfAttribute(
	node: Node | undefined,
	text: string,
	receiver: string,
): string | null {
	if (node?.name !== "MemberExpression" || node.children.length !== 3) return null;
	const [object, , property] = node.children;
	const isSelf = object?.name === "VariableName" && slice(text, object) === receiver;
	return isSelf && property?.name === "PropertyName" ? slice(text, property) : null;
}

export function calleeOf(call: Node, text: string, receiver: string | null): CalleeRef {
	const target = call.children[0];
	if (target?.name === "VariableName") return { kind: "name", name: slice(text, target) };
	if (target?.name === "MemberExpression" && receiver !== null) {
		const method = selfAttribute(target, text, receiver);
		if (method !== null) return { kind: "self-method", name: method };
	}
	return { kind: "other" };
}

/** The single call a `return call(...)`, `return await call(...)` or `call(...)` statement makes. */
export function singleCall(statement: Node | undefined): Node | null {
	if (statement === undefined) return null;
	let expr: Node | undefined;
	if (statement.name === "ReturnStatement")
		expr = statement.children.find((c) => c.name !== "return");
	else if (statement.name === "ExpressionStatement") expr = statement.children[0];
	if (expr?.name === "AwaitExpression") expr = expr.children.find((c) => c.name !== "await");
	return expr?.name === "CallExpression" ? expr : null;
}

function forwardedName(entry: ArgEntry, text: string): string | null {
	if (entry.kind === "other" || entry.value?.name !== "VariableName") return null;
	return slice(text, entry.value);
}

function matchesKind(entry: ArgEntry, param: ParamFact): boolean {
	if (entry.kind === "star") return param.kind === "var-positional";
	if (entry.kind === "double-star") return param.kind === "var-keyword";
	return param.kind !== "var-positional" && param.kind !== "var-keyword";
}

/** Every own parameter appears exactly once, with matching kind and positional order. */
function forwardsAll(
	entries: readonly ArgEntry[],
	own: readonly ParamFact[],
	text: string,
): boolean {
	const counts = new Map<string, number>();
	const positional: string[] = [];
	for (const entry of entries) {
		const name = forwardedName(entry, text);
		const param = own.find((candidate) => candidate.name === name);
		if (name === null || param === undefined || !matchesKind(entry, param)) return false;
		if (entry.kind === "keyword" && entry.name !== name) return false;
		counts.set(name, (counts.get(name) ?? 0) + 1);
		if (entry.kind === "positional") positional.push(name);
	}
	if (own.some((param) => counts.get(param.name) !== 1)) return false;
	const declared = own.filter((param) => param.kind === "positional").map((param) => param.name);
	const expected = declared.filter((name) => positional.includes(name));
	return expected.every(
		(name, index) => positional.filter((n) => declared.includes(n))[index] === name,
	);
}

function describeTarget(
	target: Node,
	own: readonly ParamFact[],
	receiver: string | null,
	text: string,
): Pick<ForwardFact, "delegate" | "delegateKind"> | null {
	if (target.name === "VariableName")
		return own.length === 0 || BUILTINS.has(slice(text, target)) || slice(text, target) === receiver
			? null
			: { delegate: null, delegateKind: "function" };
	const object = target.name === "MemberExpression" ? target.children[0] : undefined;
	if (object === undefined) return null;
	const delegate = slice(text, object);
	if (delegate === "super()") return { delegate, delegateKind: "super" };
	if (delegate === receiver) return own.length === 0 ? null : { delegate, delegateKind: "other" };
	const selfAttr =
		receiver !== null && new RegExp(`^${receiver}(\\.[A-Za-z_][A-Za-z0-9_]*)+$`).test(delegate);
	// A zero-argument call on some other object is a lookup, not delegation.
	if (!selfAttr && own.length === 0) return null;
	return { delegate, delegateKind: selfAttr ? "self-attribute" : "other" };
}

/** A body that only hands its parameters to one call, unchanged and in order. */
export function forwardOf(
	call: Node,
	params: readonly ParamFact[],
	receiver: string | null,
	text: string,
): ForwardFact | null {
	const own = receiver === null ? params : params.slice(1);
	const target = call.children[0];
	if (target === undefined || !forwardsAll(parseArgs(child(call, "ArgList"), text), own, text))
		return null;
	const described = describeTarget(target, own, receiver, text);
	if (described === null) return null;
	return { target: slice(text, target), ...described, addsDefaults: own.some((p) => p.hasDefault) };
}

/** `self.a` or `self.a.b` as (held, attribute): the attribute read directly or through one held object. */
function readPath(
	node: Node | undefined,
	text: string,
	receiver: string,
): { held: string | null; attribute: string } | null {
	const direct = selfAttribute(node, text, receiver);
	if (direct !== null) return { held: null, attribute: direct };
	if (node?.name !== "MemberExpression" || node.children.length !== 3) return null;
	const property = node.children[2];
	const held = selfAttribute(node.children[0], text, receiver);
	return held !== null && property?.name === "PropertyName"
		? { held, attribute: slice(text, property) }
		: null;
}

function getterOf(
	name: string,
	params: readonly ParamFact[],
	statement: Node,
	text: string,
	receiver: string,
	viaProperty: boolean,
): AccessorFact | null {
	if (params.length !== 1 || statement.name !== "ReturnStatement") return null;
	const path = readPath(
		statement.children.find((c) => c.name !== "return"),
		text,
		receiver,
	);
	if (path === null) return null;
	return {
		kind: path.held === null ? "getter" : "proxy",
		property: name,
		attribute: path.attribute,
		viaProperty,
		held: path.held,
	};
}

function setterOf(
	name: string,
	params: readonly ParamFact[],
	statement: Node,
	text: string,
	receiver: string,
	viaProperty: boolean,
): AccessorFact | null {
	if (
		params.length !== 2 ||
		statement.name !== "AssignStatement" ||
		statement.children.length !== 3
	)
		return null;
	const [target, op, value] = statement.children;
	const attribute = selfAttribute(target, text, receiver);
	const assignsParam = value?.name === "VariableName" && slice(text, value) === params[1]?.name;
	return attribute !== null && op?.name === "AssignOp" && assignsParam
		? { kind: "setter", property: name, attribute, viaProperty, held: null }
		: null;
}

/**
 * A one-statement accessor: `@property` / `@x.setter` forms, or a plain method (`get_x`, `set_x`)
 * that returns one attribute, reads it through one held object, or assigns a parameter to it.
 */
export function accessorOf(
	name: string,
	decorators: readonly string[],
	params: readonly ParamFact[],
	body: readonly Node[],
	text: string,
	receiver: string | null,
): AccessorFact | null {
	const statement = body[0];
	if (receiver === null || body.length !== 1 || statement === undefined) return null;
	if (decorators.includes("property"))
		return getterOf(name, params, statement, text, receiver, true);
	if (decorators.includes(`${name}.setter`))
		return setterOf(name, params, statement, text, receiver, true);
	if (decorators.length > 0 || isDunder(name)) return null;
	return (
		getterOf(name, params, statement, text, receiver, false) ??
		setterOf(name, params, statement, text, receiver, false)
	);
}

/** A property getter or setter of one attribute: the only accessor form the pair rule counts. */
export function isPropertyAccessor(accessor: AccessorFact | null): accessor is AccessorFact {
	return accessor?.viaProperty === true && accessor.kind !== "proxy";
}
