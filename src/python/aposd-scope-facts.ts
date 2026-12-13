/** Whole-body reads of one function: bare names, decisions, `__init__` attribute origins, suppress. */

import type {
	AttributeOrigin,
	HeldCall,
	NamedCallee,
	ParamFact,
	SuppressFact,
} from "./aposd-fact-types.ts";
import { calleeOf, selfAttribute } from "./aposd-forward.ts";
import { parseArgs, slice, walkOwn } from "./aposd-syntax.ts";
import { decisionsAt } from "./function-inventory.ts";
import { type Node, range } from "./tree.ts";

/** Names read anywhere in a body (nested scopes included), without keyword-argument names. */
export function refsOf(body: Node | undefined, text: string): string[] {
	const names = new Set<string>();
	const go = (node: Node, parent: Node | null, at: number): void => {
		if (node.name === "VariableName") {
			const keyword = parent?.name === "ArgList" && parent.children[at + 1]?.name === "AssignOp";
			const defined = parent?.name === "FunctionDefinition" || parent?.name === "ClassDefinition";
			if (!keyword && !defined) names.add(slice(text, node));
		}
		for (const [index, part] of node.children.entries()) go(part, node, index);
	};
	if (body !== undefined) go(body, null, 0);
	return [...names].sort();
}

/** Distinct named and `self.`-method callees of the calls in a body's own scope, sorted. */
export function calleesOf(
	body: Node | undefined,
	receiver: string | null,
	text: string,
): NamedCallee[] {
	const found = new Map<string, NamedCallee>();
	if (body !== undefined)
		walkOwn(body, (node) => {
			if (node.name !== "CallExpression") return;
			const callee = calleeOf(node, text, receiver);
			if (callee.kind !== "other") found.set(`${callee.kind}:${callee.name}`, callee);
		});
	return [...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, callee]) => callee);
}

/** Local names assigned exactly once, from `self.<attribute>...`: `client = self._client`. */
function selfAliases(body: Node, text: string, receiver: string | null): Map<string, string> {
	const seen = new Map<string, string | null>();
	walkOwn(body, (node) => {
		if (node.name !== "AssignStatement") return;
		const [target, op, value] = node.children;
		if (target?.name !== "VariableName" || op?.name !== "AssignOp") return;
		const name = slice(text, target);
		const root = value === undefined ? null : selfRoot(value, text, receiver);
		seen.set(name, seen.has(name) ? null : root);
	});
	return new Map([...seen].flatMap(([name, root]) => (root === null ? [] : [[name, root]])));
}

/** The attribute a `self.<attribute>(...)`-rooted expression starts at; subscripts are transparent. */
function selfRoot(expression: Node, text: string, receiver: string | null): string | null {
	const hops: Node[] = [];
	let node = expression;
	while (node.name === "MemberExpression" && node.children[0] !== undefined) {
		if (node.children.length === 3) hops.unshift(node.children[2] as Node);
		node = node.children[0];
	}
	const first = hops[0];
	return node.name === "VariableName" &&
		receiver !== null &&
		slice(text, node) === receiver &&
		first?.name === "PropertyName"
		? slice(text, first)
		: null;
}

/**
 * What a call target is held through: `self.<attribute>.m()` (also through subscripts or a local
 * alias of the attribute) or `super().m()`. Plain names (imports, constructors, builtins,
 * parameters) and `self.method()` are not held.
 */
function heldRoot(
	target: Node,
	text: string,
	receiver: string | null,
	aliases: ReadonlyMap<string, string>,
): HeldCall | null {
	const callTarget = (node: Node): Node | undefined =>
		node.name === "CallExpression" ? node.children[0] : undefined;
	let node = target;
	const hops: Node[] = [];
	while (node.name === "MemberExpression" && node.children[0] !== undefined) {
		if (node.children.length === 3) hops.unshift(node.children[2] as Node);
		node = node.children[0];
	}
	const callee = callTarget(node);
	if (callee?.name === "VariableName" && slice(text, callee) === "super") return { kind: "super" };
	if (node.name !== "VariableName" || hops.length === 0) return null;
	const alias = aliases.get(slice(text, node));
	if (alias !== undefined) return { kind: "self-attribute", attribute: alias };
	const attribute = selfRoot(target, text, receiver);
	return attribute !== null && hops.length >= 2 ? { kind: "self-attribute", attribute } : null;
}

/** Distinct held receivers of the calls in a body's own scope, sorted. */
export function heldCallsOf(
	body: Node | undefined,
	receiver: string | null,
	text: string,
): HeldCall[] {
	const found = new Map<string, HeldCall>();
	if (body !== undefined) {
		const aliases = selfAliases(body, text, receiver);
		walkOwn(body, (node) => {
			const target = node.name === "CallExpression" ? node.children[0] : undefined;
			const held = target === undefined ? null : heldRoot(target, text, receiver, aliases);
			if (held !== null) found.set(JSON.stringify(held), held);
		});
	}
	return [...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, held]) => held);
}

const OWN_SCOPE_END = new Set(["FunctionDefinition", "LambdaExpression", "ClassDefinition"]);

/** Each child of a statement paired with whether it is the body of an `except` clause. */
function withHandlerFlags(node: Node): { part: Node; handler: boolean }[] {
	let handlerNext = false;
	return node.children.map((part) => {
		if (part.name === "except") handlerNext = true;
		else if (part.name === "finally" || part.name === "else") handlerNext = false;
		const handler = handlerNext && part.name === "Body";
		if (part.name === "Body") handlerNext = false;
		return { part, handler };
	});
}

/** Raise statements in a body's own scope that sit outside every `except` handler. */
export function raiseSitesOf(body: Node | undefined): number {
	const count = (node: Node, inHandler: boolean): number => {
		const own = node.name === "RaiseStatement" && !inHandler ? 1 : 0;
		if (OWN_SCOPE_END.has(node.name)) return own;
		return withHandlerFlags(node).reduce(
			(total, { part, handler }) => total + count(part, inHandler || handler),
			own,
		);
	};
	return body === undefined ? 0 : count(body, false);
}

/** Branching decisions in the whole body, nested scopes included; `and` / `or` are not counted. */
export function decisionsIn(body: Node | undefined, text: string): number {
	let total = 0;
	const go = (node: Node): void => {
		if (node.name !== "and" && node.name !== "or") total += decisionsAt(node, text);
		for (const part of node.children) go(part);
	};
	if (body !== undefined) go(body);
	return total;
}

/** How `__init__` produced each `self.<x>`: from a parameter, from a call, or otherwise. */
export function attributeOrigins(
	body: Node,
	params: readonly ParamFact[],
	receiver: string,
	text: string,
): AttributeOrigin[] {
	const origins: AttributeOrigin[] = [];
	const own = new Set(params.slice(1).map((param) => param.name));
	walkOwn(body, (node) => {
		if (node.name !== "AssignStatement") return;
		const op = node.children.findIndex((c) => c.name === "AssignOp");
		const attribute = selfAttribute(node.children[0], text, receiver);
		const value = op === -1 ? undefined : node.children[op + 1];
		if (attribute === null || value === undefined) return;
		if (value.name === "VariableName" && own.has(slice(text, value)))
			origins.push({ attribute, kind: "param", callee: null });
		else if (value.name === "CallExpression" && value.children[0] !== undefined)
			origins.push({ attribute, kind: "call", callee: slice(text, value.children[0]) });
		else origins.push({ attribute, kind: "other", callee: null });
	});
	return origins;
}

const SUPPRESS = /(?:^|\.)suppress$/;

/** The `with suppress(...)` statement's facts when its only context manager is `suppress`. */
export function suppressOf(
	node: Node,
	text: string,
	starts: readonly number[],
	callable: number | null,
	sole: Node | undefined,
): SuppressFact | null {
	const items = node.children.filter(
		(c) => c.name !== "with" && c.name !== "Body" && c.name !== "," && c.name !== "Comment",
	);
	const [call] = items;
	const target = call?.children[0];
	if (items.length !== 1 || call?.name !== "CallExpression" || target === undefined) return null;
	if (!SUPPRESS.test(slice(text, target))) return null;
	const args = call.children.find((c) => c.name === "ArgList");
	return {
		range: range(starts, node.from, node.to),
		types: parseArgs(args, text).map((entry) =>
			entry.value === null ? "" : slice(text, entry.value),
		),
		callable,
		wholeFunction: sole !== undefined && sole.from === node.from,
	};
}
