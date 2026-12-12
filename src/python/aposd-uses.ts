/** Parameter-use classification, raised exceptions and except handlers from the Lezer tree. */
import type { Range } from "../contract/index.ts";
import type { HandlerFact, ParamFact, ParamUse } from "./aposd-fact-types.ts";
import { calleeOf, singleCall } from "./aposd-forward.ts";
import { parseArgs, slice, statementsOf, walkOwn } from "./aposd-syntax.ts";
import { type Node, range } from "./tree.ts";

/** Distinct names raised directly in one body, sorted. */
export function raisedIn(body: Node | undefined, text: string): string[] {
	const names = new Set<string>();
	if (body === undefined) return [];
	walkOwn(body, (node) => {
		if (node.name !== "RaiseStatement") return;
		const value = node.children.find((c) => c.name !== "raise");
		const target = value?.name === "CallExpression" ? value.children[0] : value;
		if (target?.name === "VariableName" || target?.name === "MemberExpression")
			names.add(slice(text, target));
	});
	return [...names].sort();
}

const NESTED_SCOPES = (name: string): boolean =>
	name === "FunctionDefinition" ||
	name === "LambdaExpression" ||
	name === "ClassDefinition" ||
	name.includes("Comprehension");

function recordUse(
	use: ParamUse,
	node: Node,
	parent: Node,
	grand: Node | null,
	nested: boolean,
	text: string,
	receiver: string | null,
): void {
	const isKeywordName =
		parent.name === "ArgList" &&
		parent.children[parent.children.indexOf(node) + 1]?.name === "AssignOp";
	if (isKeywordName) return;
	const direct = !nested && parent.name === "ArgList" && grand?.name === "CallExpression";
	const entry = direct
		? parseArgs(parent, text).find((candidate) => candidate.value === node)
		: undefined;
	if (
		grand === null ||
		entry === undefined ||
		entry.kind === "other" ||
		entry.kind === "double-star"
	) {
		use.otherUses += 1;
		return;
	}
	const callee = calleeOf(grand, text, receiver);
	if (entry.kind === "positional" && entry.index !== null)
		use.passes.push({ callee, arg: { kind: "positional", index: entry.index } });
	else if (entry.kind === "keyword" && entry.name !== null)
		use.passes.push({ callee, arg: { kind: "keyword", name: entry.name } });
	else use.passes.push({ callee, arg: { kind: "star" } });
}

/** How each parameter is used: passed to a call, or read in any other way. */
export function paramUses(
	body: Node,
	params: readonly ParamFact[],
	receiver: string | null,
	text: string,
): ParamUse[] {
	const uses = new Map<string, ParamUse>(
		params.map((param) => [param.name, { param: param.name, otherUses: 0, passes: [] }]),
	);
	const go = (node: Node, parent: Node, grand: Node | null, nested: boolean): void => {
		const use = node.name === "VariableName" ? uses.get(slice(text, node)) : undefined;
		if (use !== undefined) recordUse(use, node, parent, grand, nested, text, receiver);
		const inner = nested || NESTED_SCOPES(node.name);
		for (const part of node.children) go(part, node, parent, inner);
	};
	for (const part of body.children) go(part, body, null, false);
	return [...uses.values()];
}

function normalizedKey(node: Node, text: string, bound: string | null): string {
	const tokens: string[] = [];
	const go = (current: Node): void => {
		if (current.name === "Comment") return;
		if (current.children.length > 0) {
			for (const part of current.children) go(part);
			return;
		}
		const value = slice(text, current);
		tokens.push(
			bound !== null && current.name === "VariableName" && value === bound ? "$e" : value,
		);
	};
	go(node);
	return tokens.join(" ");
}

/** Calls made in the handler's own scope; nested defs and lambdas are not entered. */
function countCalls(body: Node): number {
	let calls = 0;
	walkOwn(body, (node) => {
		if (node.name === "CallExpression") calls += 1;
	});
	return calls;
}

const LOG_METHODS = new Set([
	"debug",
	"info",
	"warning",
	"warn",
	"error",
	"exception",
	"critical",
	"fatal",
	"log",
]);

/** Receiver chain of `self.a.b(...)`: the method name and the attribute names between `self` and it. */
function selfRootedCall(
	target: Node | undefined,
	text: string,
): { method: string; holders: string[] } | null {
	if (target?.name !== "MemberExpression" || target.children.length !== 3) return null;
	const property = target.children[2];
	if (property?.name !== "PropertyName") return null;
	const holders: string[] = [];
	let object = target.children[0];
	while (object?.name === "MemberExpression" && object.children.length === 3) {
		const step = object.children[2];
		if (step?.name !== "PropertyName") return null;
		holders.unshift(slice(text, step));
		object = object.children[0];
	}
	if (object?.name !== "VariableName" || slice(text, object) !== "self" || holders.length < 1)
		return null;
	return { method: slice(text, property), holders };
}

function passesName(call: Node, bound: string | null, text: string): boolean {
	if (bound === null) return false;
	const args = call.children.find((c) => c.name === "ArgList");
	if (args === undefined) return false;
	return parseArgs(args, text).some(
		(entry) => entry.value?.name === "VariableName" && slice(text, entry.value) === bound,
	);
}

/**
 * A bare or `return` call to a plain name, a `self.` method or a method on something `self` holds
 * (`self.x.handle(e)`); logging, constructors, other `obj.attr(...)` calls and `self.x.m(...)` that
 * never receives the bound exception do not count.
 */
function delegatesToHelper(
	statement: Node | undefined,
	text: string,
	bound: string | null,
): boolean {
	const call = singleCall(statement);
	if (call === null) return false;
	const callee = calleeOf(call, text, "self");
	if (callee.kind === "other") {
		const rooted = selfRootedCall(call.children[0], text);
		if (rooted === null) return false;
		const { method, holders } = rooted;
		return (
			!/^[A-Z]/.test(method) &&
			!LOG_METHODS.has(method) &&
			!/log/i.test(holders.at(-1) ?? "") &&
			passesName(call, bound, text)
		);
	}
	return !/^[A-Z]/.test(callee.name);
}

function handlerAt(
	kids: readonly Node[],
	at: number,
	text: string,
	starts: readonly number[],
	callable: number | null,
): HandlerFact | null {
	const typeNodes: Node[] = [];
	let bound: string | null = null;
	let cursor = at + 1;
	while (cursor < kids.length && kids[cursor]?.name !== "Body") {
		const current = kids[cursor];
		if (current?.name === "as") {
			const name = kids[cursor + 1];
			bound = name === undefined ? null : slice(text, name);
			cursor += 1;
		} else if (current !== undefined && current.name !== "*") typeNodes.push(current);
		cursor += 1;
	}
	const body = kids[cursor];
	const head = kids[at];
	if (body === undefined || head === undefined) return null;
	const first = typeNodes[0];
	const last = typeNodes.at(-1);
	const span: Range = range(starts, head.from, body.to);
	const statements = statementsOf(body);
	let reraises = false;
	walkOwn(body, (node) => {
		if (node.name === "RaiseStatement") reraises = true;
	});
	return {
		range: span,
		exceptionType:
			first === undefined || last === undefined ? null : text.slice(first.from, last.to),
		bodyKey: normalizedKey(body, text, bound),
		statements: statements.length,
		delegates: statements.length === 1 && delegatesToHelper(statements[0], text, bound),
		calls: countCalls(body),
		reraises,
		callable,
	};
}

/** The `except` clauses of one `try` statement. */
export function handlersOf(
	node: Node,
	text: string,
	starts: readonly number[],
	callable: number | null,
): HandlerFact[] {
	const out: HandlerFact[] = [];
	for (const [index, part] of node.children.entries()) {
		if (part.name !== "except") continue;
		const handler = handlerAt(node.children, index, text, starts, callable);
		if (handler !== null) out.push(handler);
	}
	return out;
}
