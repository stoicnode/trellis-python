/** Calls whose result a body keeps working with: the evidence that it converts an argument. */
import { slice, walkOwn } from "./aposd-syntax.ts";
import type { Node } from "./tree.ts";

interface Binding {
	/** Plain local names the statement binds; an attribute or subscript target stores, it does not bind. */
	targets: Set<string>;
	targetNodes: Set<Node>;
	values: readonly Node[];
}

const BINDING_NODES = new Set(["AssignStatement", "UpdateStatement", "NamedExpression"]);

/** The plain names a target binds; an attribute or subscript target stores, it does not bind. */
function targetsIn(nodes: readonly Node[], into: Node[]): void {
	for (const node of nodes) {
		if (node.name === "VariableName") into.push(node);
		else if (node.name !== "MemberExpression" && node.name !== "TypeDef")
			targetsIn(node.children, into);
	}
}

function bindingOf(node: Node, text: string): Binding | null {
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
		values: kids.slice(op + 1),
	};
}

function callsWithin(nodes: readonly Node[], into: Node[]): void {
	for (const node of nodes) {
		if (node.name === "CallExpression") into.push(node);
		callsWithin(node.children, into);
	}
}

/** Wrappers that pass a value through unchanged on its way out. */
const WRAPPERS = new Set(["ParenthesizedExpression", "TupleExpression"]);
const HANDS_BACK = new Set(["ReturnStatement", "YieldStatement", "YieldExpression"]);

/** Name nodes a `return` or `yield` sends out as they are, alone or in a tuple. */
function handedBack(nodes: readonly Node[], into: Set<Node>): void {
	for (const node of nodes) {
		if (node.name === "VariableName") into.add(node);
		else if (WRAPPERS.has(node.name)) handedBack(node.children, into);
	}
}

/**
 * Names the body itself reads. Returning or yielding a name only hands the value back, and so
 * does a nested function or lambda that captures it for later, so neither counts.
 */
function readNames(body: Node, text: string, skip: Set<Node>): Set<string> {
	const names = new Set<string>();
	walkOwn(body, (node) => {
		if (HANDS_BACK.has(node.name)) handedBack(node.children, skip);
		if (node.name === "VariableName" && !skip.has(node)) names.add(slice(text, node));
	});
	return names;
}

/** Calls assigned to a local that the body then reads for something other than returning it. */
export function consumedCalls(body: Node, text: string): Set<Node> {
	const bindings: Binding[] = [];
	walkOwn(body, (node) => {
		const binding = bindingOf(node, text);
		if (binding !== null) bindings.push(binding);
	});
	const skip = new Set(bindings.flatMap((binding) => [...binding.targetNodes]));
	const read = readNames(body, text, skip);
	const calls: Node[] = [];
	for (const binding of bindings)
		if ([...binding.targets].some((name) => read.has(name))) callsWithin(binding.values, calls);
	return new Set(calls);
}
