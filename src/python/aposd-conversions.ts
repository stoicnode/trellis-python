/** Calls whose result a body keeps working with: the evidence that it converts an argument. */
import { slice, walkOwn } from "./aposd-syntax.ts";
import type { Node } from "./tree.ts";

interface Binding {
	/** Plain local names the statement binds; an attribute or subscript target stores, it does not bind. */
	targets: Set<string>;
	targetNodes: Set<Node>;
	/** Where the statement starts, or the start of the outermost loop around it: a loop carries the name round. */
	from: number;
	values: readonly Node[];
}

const LOOPS = new Set(["ForStatement", "WhileStatement"]);
const BINDING_NODES = new Set(["AssignStatement", "UpdateStatement", "NamedExpression"]);

/** The plain names a target binds; an attribute or subscript target stores, it does not bind. */
function targetsIn(nodes: readonly Node[], into: Node[]): void {
	for (const node of nodes) {
		if (node.name === "VariableName") into.push(node);
		else if (node.name !== "MemberExpression" && node.name !== "TypeDef")
			targetsIn(node.children, into);
	}
}

function bindingOf(node: Node, text: string, loops: readonly Node[]): Binding | null {
	// An argument list also holds `=`, for keywords, and binds nothing.
	if (!BINDING_NODES.has(node.name)) return null;
	const kids = node.children;
	let op = -1;
	for (const [at, kid] of kids.entries())
		if (kid.name === "AssignOp" || kid.name === "UpdateOp") op = at;
	if (op === -1) return null;
	const targetNodes: Node[] = [];
	targetsIn(kids.slice(0, op), targetNodes);
	return {
		targets: new Set(targetNodes.map((target) => slice(text, target))),
		targetNodes: new Set(targetNodes),
		from: Math.min(
			node.from,
			...loops.filter((loop) => within(loop, node)).map((loop) => loop.from),
		),
		values: kids.slice(op + 1),
	};
}

function within(outer: Node, inner: Node): boolean {
	return outer.from <= inner.from && inner.to <= outer.to;
}

function callsWithin(nodes: readonly Node[], into: Node[]): void {
	for (const node of nodes) {
		if (node.name === "CallExpression") into.push(node);
		callsWithin(node.children, into);
	}
}

/** Wrappers that pass a value through unchanged on its way out. */
const WRAPPERS = new Set([
	"ParenthesizedExpression",
	"TupleExpression",
	"ArrayExpression",
	"SetExpression",
	"DictionaryExpression",
]);
const HANDS_BACK = new Set(["ReturnStatement", "YieldStatement", "YieldExpression"]);

/** Name nodes a `return` or `yield` sends out as they are, alone or inside a tuple, list, set or dict display. */
function handedBack(nodes: readonly Node[], into: Set<Node>): void {
	for (const node of nodes) {
		if (node.name === "VariableName") into.add(node);
		else if (WRAPPERS.has(node.name)) handedBack(node.children, into);
	}
}

/**
 * Names the body itself reads, with where. Returning or yielding a name only hands the value back, and so
 * does a nested function or lambda that captures it for later, so neither counts.
 */
function reads(body: Node, text: string, skip: Set<Node>): { name: string; at: number }[] {
	const found: { name: string; at: number }[] = [];
	walkOwn(body, (node) => {
		if (HANDS_BACK.has(node.name)) handedBack(node.children, skip);
		if (node.name === "VariableName" && !skip.has(node))
			found.push({ name: slice(text, node), at: node.from });
	});
	return found;
}

/**
 * Calls assigned to a local that the body then reads for something other than returning it. A read counts toward
 * the binding it follows, so an earlier use of the same name for something else is not a use of the result.
 */
export function consumedCalls(body: Node, text: string): Set<Node> {
	const bindings: Binding[] = [];
	const loops: Node[] = [];
	walkOwn(body, (node) => {
		if (LOOPS.has(node.name)) loops.push(node);
	});
	walkOwn(body, (node) => {
		const binding = bindingOf(node, text, loops);
		if (binding !== null) bindings.push(binding);
	});
	const skip = new Set(bindings.flatMap((binding) => [...binding.targetNodes]));
	const read = reads(body, text, skip);
	const calls: Node[] = [];
	for (const binding of bindings)
		if (read.some((use) => binding.targets.has(use.name) && use.at >= binding.from))
			callsWithin(binding.values, calls);
	return new Set(calls);
}
