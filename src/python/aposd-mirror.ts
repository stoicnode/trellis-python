/**
 * Mirror bodies: argument defaulting plus one same-named call on a held object or `super()`, args
 * passed along as plain values. No other call, `with`, `raise`, loop, `try` or attribute write; a
 * `super()` mirror is the call alone.
 */
import type { MirrorFact, ParamFact } from "./aposd-fact-types.ts";
import { BUILTINS, selfAttribute } from "./aposd-forward.ts";
import { type ArgEntry, bodyAfterDocstring, parseArgs, slice, walkOwn } from "./aposd-syntax.ts";
import type { Node } from "./tree.ts";

const PLAIN_LITERALS = new Set(["String", "FormatString", "Number", "Boolean", "None"]);

function isPlainValue(node: Node | null, text: string): boolean {
	if (node === null) return false;
	if (node.name === "VariableName" || PLAIN_LITERALS.has(node.name)) return true;
	if (node.name !== "CallExpression") return false;
	const callee = node.children[0];
	const args = node.children.find((c) => c.name === "ArgList");
	return (
		callee?.name === "VariableName" &&
		BUILTINS.has(slice(text, callee)) &&
		parseArgs(args, text).every(
			(entry: ArgEntry) => entry.kind !== "other" && entry.value?.name === "VariableName",
		)
	);
}

function plainArguments(call: Node, text: string): boolean {
	const args = call.children.find((c) => c.name === "ArgList");
	return parseArgs(args, text).every(
		(entry) => entry.kind !== "other" && isPlainValue(entry.value, text),
	);
}

/** The mirror a call makes (`self.<attr>.<name>(...)` or `super().<name>(...)`), or null. */
function mirrorOfCall(call: Node, name: string, receiver: string, text: string): MirrorFact | null {
	const target = call.children[0];
	if (target?.name !== "MemberExpression" || target.children.length !== 3) return null;
	if (slice(text, target.children[2] as Node) !== name) return null;
	const object = target.children[0];
	if (object !== undefined && slice(text, object) === "super()")
		return { target: "super", attribute: null, name };
	const attribute = selfAttribute(object, text, receiver);
	return attribute === null ? null : { target: "self-attribute", attribute, name };
}

const unwrapAwait = (node: Node | undefined): Node | undefined =>
	node?.name === "AwaitExpression" ? node.children.find((c) => c.name !== "await") : node;

interface Scan {
	sites: { call: Node; mirror: MirrorFact; parent: Node | null; grand: Node | null }[];
	returns: Node[];
	/** Every call in the body's own scope, mirrored or not. */
	calls: number;
}

function scan(body: Node, name: string, receiver: string, text: string): Scan {
	const found: Scan = { sites: [], returns: [], calls: 0 };
	walkOwn(body, (node, parent, grand) => {
		if (node.name === "ReturnStatement" && node.children.some((c) => c.name !== "return"))
			found.returns.push(node);
		if (node.name === "CallExpression") found.calls += 1;
		const mirror = node.name === "CallExpression" ? mirrorOfCall(node, name, receiver, text) : null;
		if (mirror !== null) found.sites.push({ call: node, mirror, parent, grand });
	});
	return found;
}

/** The statement holding the call: the call itself may sit under an `await`. */
function holder(site: Scan["sites"][number]): { statement: Node | null; bound: Node | null } {
	const awaited = site.parent?.name === "AwaitExpression";
	const statement = awaited ? site.grand : site.parent;
	if (statement?.name === "AssignStatement" && statement.children.length === 3) {
		const target = statement.children[0];
		return { statement, bound: target?.name === "VariableName" ? target : null };
	}
	return { statement: statement ?? null, bound: null };
}

function returnsOnly(
	returns: readonly Node[],
	call: Node,
	bound: Node | null,
	text: string,
): boolean {
	return returns.every((statement) => {
		const value = unwrapAwait(statement.children.find((c) => c.name !== "return"));
		if (value === undefined) return false;
		if (value.from === call.from && value.to === call.to) return true;
		return (
			bound !== null && value.name === "VariableName" && slice(text, value) === slice(text, bound)
		);
	});
}

/** Calls the mirror itself makes: the mirrored call plus builtin calls wrapped around its arguments. */
function mirrorCalls(call: Node, mirror: MirrorFact, text: string): number {
	const args = call.children.find((c) => c.name === "ArgList");
	const wrapped = parseArgs(args, text).filter((entry) => entry.value?.name === "CallExpression");
	// A `super()` receiver is itself a call.
	return (mirror.target === "super" ? 2 : 1) + wrapped.length;
}

/** `p = <no-call default>` or `if <test>: p = <default>` where every target is a parameter. */
function isDefaulting(statement: Node, params: ReadonlySet<string>, text: string): boolean {
	if (statement.name === "AssignStatement")
		return (
			statement.children.length === 3 &&
			statement.children[0]?.name === "VariableName" &&
			params.has(slice(text, statement.children[0] as Node))
		);
	if (statement.name !== "IfStatement") return false;
	if (statement.children.some((c) => ["else", "elif"].includes(c.name))) return false;
	const body = statement.children.find((c) => c.name === "Body");
	const inner = bodyAfterDocstring(body);
	return inner.length > 0 && inner.every((part) => isDefaulting(part, params, text));
}

/** The statement is `return <bound>` for a bound call result. */
function returnsBound(statement: Node, bound: Node | null, text: string): boolean {
	if (statement.name !== "ReturnStatement" || bound === null) return false;
	const value = statement.children.find((c) => c.name !== "return");
	return value?.name === "VariableName" && slice(text, value) === slice(text, bound);
}

/** Every other top-level statement only defaults a parameter (self mirrors) or returns the bound result. */
function restIsDefaulting(
	body: Node,
	site: { statement: Node; bound: Node | null; mirror: MirrorFact },
	params: readonly ParamFact[],
	text: string,
): boolean {
	const names = new Set(params.slice(1).map((param) => param.name));
	const rest = bodyAfterDocstring(body).filter(
		(part) => part !== site.statement && !returnsBound(part, site.bound, text),
	);
	if (site.mirror.target === "super") return rest.length === 0;
	return rest.every((part) => isDefaulting(part, names, text));
}

/** A bare call, a returned call, or a bound call whose result the body goes on to return. */
function hasResultShape(statement: Node, bound: Node | null, returns: readonly Node[]): boolean {
	if (statement.name === "ExpressionStatement" || statement.name === "ReturnStatement") return true;
	return bound !== null && returns.length > 0;
}

/**
 * One same-named call on a held attribute or `super()`, nothing else returned; null otherwise.
 * Besides the call, a `self.<attr>` mirror may default its own parameters; a `super()` mirror may not.
 */
export function mirrorOf(
	body: Node | undefined,
	name: string,
	receiver: string | null,
	params: readonly ParamFact[],
	text: string,
): MirrorFact | null {
	if (body === undefined || receiver === null) return null;
	const found = scan(body, name, receiver, text);
	const [site] = found.sites;
	if (found.sites.length !== 1 || site === undefined) return null;
	if (found.calls !== mirrorCalls(site.call, site.mirror, text) || !plainArguments(site.call, text))
		return null;
	const { statement, bound } = holder(site);
	if (statement === null || !bodyAfterDocstring(body).includes(statement)) return null;
	if (!hasResultShape(statement, bound, found.returns)) return null;
	const own = statement.name === "ReturnStatement" ? [statement] : found.returns;
	if (!returnsOnly(own, site.call, bound, text)) return null;
	return restIsDefaulting(body, { statement, bound, mirror: site.mirror }, params, text)
		? site.mirror
		: null;
}
