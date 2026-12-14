/** Calls whose result a body keeps working with: the evidence that it converts an argument. */
import { boundNames, slice, walkOwn } from "./aposd-syntax.ts";
import type { Node } from "./tree.ts";

interface Binding {
	/** Plain local names the statement binds; an attribute or subscript target stores, it does not bind. */
	targets: Set<string>;
	targetNodes: Set<Node>;
	values: readonly Node[];
}

function bindingOf(node: Node, text: string): Binding | null {
	const kids = node.children;
	let op = -1;
	for (const [at, kid] of kids.entries())
		if (kid.name === "AssignOp" || kid.name === "UpdateOp") op = at;
	if (op === -1) return null;
	const before = kids.slice(0, op).filter((c) => c.name !== "TypeDef");
	const targets = new Set<string>();
	boundNames(before, text, targets);
	const targetNodes = new Set(before.filter((c) => c.name === "VariableName"));
	return { targets, targetNodes, values: kids.slice(op + 1) };
}

function callsWithin(nodes: readonly Node[], into: Node[]): void {
	for (const node of nodes) {
		if (node.name === "CallExpression") into.push(node);
		callsWithin(node.children, into);
	}
}

/**
 * Names the body itself reads. A bare `return name` only hands the value back, and so does a
 * nested function or lambda that captures it for later, so neither counts.
 */
function readNames(body: Node, text: string, skip: ReadonlySet<Node>): Set<string> {
	const names = new Set<string>();
	walkOwn(body, (node, parent) => {
		const handedBack = parent?.name === "ReturnStatement";
		if (node.name === "VariableName" && !handedBack && !skip.has(node))
			names.add(slice(text, node));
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
