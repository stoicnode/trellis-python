/** Small Lezer-tree readers shared by the APOSD fact extractors. */
import type { ParamFact } from "./aposd-fact-types.ts";
import type { Node } from "./tree.ts";

export function child(node: Node, name: string): Node | undefined {
	return node.children.find((part) => part.name === name);
}

export function slice(text: string, node: Node): string {
	return text.slice(node.from, node.to);
}

/** Statements of a suite, flattening one-line statement groups; trivia dropped. */
export function statementsOf(body: Node | undefined): Node[] {
	const out: Node[] = [];
	const collect = (node: Node): void => {
		for (const part of node.children) {
			if (part.name === ":" || part.name === ";" || part.name === "Comment") continue;
			if (part.name === "StatementGroup") collect(part);
			else out.push(part);
		}
	};
	if (body !== undefined) collect(body);
	return out;
}

function isDocstring(node: Node): boolean {
	return (
		node.name === "ExpressionStatement" &&
		node.children.length === 1 &&
		node.children[0]?.name === "String"
	);
}

/** The suite's statements without its leading docstring. */
export function bodyAfterDocstring(body: Node | undefined): Node[] {
	const statements = statementsOf(body);
	const first = statements[0];
	return first !== undefined && isDocstring(first) ? statements.slice(1) : statements;
}

interface ParamState {
	params: ParamFact[];
	afterStar: boolean;
	star: "*" | "**" | null;
	inDefault: boolean;
}

function onStar(state: ParamState, part: Node, next: Node | undefined): void {
	if (part.name === "*" && next?.name !== "VariableName") state.afterStar = true;
	else state.star = part.name === "**" ? "**" : "*";
}

function onName(state: ParamState, name: string): void {
	const { star, afterStar } = state;
	const kind: ParamFact["kind"] =
		star === "*"
			? "var-positional"
			: star === "**"
				? "var-keyword"
				: afterStar
					? "keyword-only"
					: "positional";
	state.params.push({ name, kind, hasDefault: false, annotation: null });
	if (star === "*") state.afterStar = true;
	state.star = null;
}

function onAnnotation(state: ParamState, part: Node, text: string): void {
	const last = state.params.at(-1);
	const first = part.children.find((c) => c.name !== ":");
	if (last !== undefined && first !== undefined)
		last.annotation = text.slice(first.from, part.to).trim();
}

function step(state: ParamState, part: Node, next: Node | undefined, text: string): void {
	if (part.name === ",") state.inDefault = false;
	else if (state.inDefault) return;
	else if (part.name === "*" || part.name === "**") onStar(state, part, next);
	else if (part.name === "AssignOp") {
		state.inDefault = true;
		const last = state.params.at(-1);
		if (last !== undefined) last.hasDefault = true;
	} else if (part.name === "TypeDef") onAnnotation(state, part, text);
	else if (part.name === "VariableName") onName(state, slice(text, part));
}

export function parseParams(list: Node | undefined, text: string): ParamFact[] {
	const state: ParamState = { params: [], afterStar: false, star: null, inDefault: false };
	const kids = list?.children ?? [];
	for (const [index, part] of kids.entries()) step(state, part, kids[index + 1], text);
	return state.params;
}

export interface ArgEntry {
	kind: "positional" | "keyword" | "star" | "double-star" | "other";
	name: string | null;
	value: Node | null;
	/** Position among positional arguments; null after a `*` argument. */
	index: number | null;
}

function argGroups(list: Node): Node[][] {
	const groups: Node[][] = [[]];
	for (const part of list.children) {
		if (part.name === "(" || part.name === ")" || part.name === "Comment") continue;
		if (part.name === ",") groups.push([]);
		else groups.at(-1)?.push(part);
	}
	return groups.filter((group) => group.length > 0);
}

function classify(group: Node[], text: string, position: number | null): ArgEntry {
	const [first, second, third] = group;
	if (first?.name === "*" || first?.name === "**")
		return {
			kind: first.name === "*" ? "star" : "double-star",
			name: null,
			value: second ?? null,
			index: null,
		};
	if (first?.name === "VariableName" && second?.name === "AssignOp")
		return { kind: "keyword", name: slice(text, first), value: third ?? null, index: null };
	if (group.length === 1)
		return { kind: "positional", name: null, value: first ?? null, index: position };
	return { kind: "other", name: null, value: null, index: null };
}

export function parseArgs(list: Node | undefined, text: string): ArgEntry[] {
	const entries: ArgEntry[] = [];
	let position: number | null = 0;
	for (const group of list === undefined ? [] : argGroups(list)) {
		const entry = classify(group, text, position);
		entries.push(entry);
		if (entry.kind === "star") position = null;
		else if (position !== null && (entry.kind === "positional" || entry.kind === "other"))
			position += 1;
	}
	return entries;
}

const OPAQUE = new Set(["FunctionDefinition", "LambdaExpression", "ClassDefinition"]);

/** Visit a body's own nodes; nested functions, lambdas and classes are visited but not entered. */
export function walkOwn(
	root: Node,
	visit: (node: Node, parent: Node | null, grand: Node | null) => void,
): void {
	const go = (current: Node, parent: Node | null, grand: Node | null): void => {
		visit(current, parent, grand);
		if (OPAQUE.has(current.name)) return;
		for (const part of current.children) go(part, current, parent);
	};
	for (const part of root.children) go(part, root, null);
}

export function boundNames(nodes: readonly Node[], text: string, into: Set<string>): void {
	for (const node of nodes) {
		if (node.name === "VariableName") into.add(slice(text, node));
		else if (node.name !== "MemberExpression") boundNames(node.children, text, into);
	}
}

function loopAndAliasTargets(kids: readonly Node[], text: string, into: Set<string>): void {
	for (const [index, part] of kids.entries()) {
		if (part.name !== "for" && part.name !== "as") continue;
		const stop =
			part.name === "for" ? kids.findIndex((c, at) => at > index && c.name === "in") : -1;
		boundNames(kids.slice(index + 1, stop === -1 ? index + 2 : stop), text, into);
	}
}

function bindingsOf(node: Node, text: string, into: Set<string>): void {
	const kids = node.children;
	if (node.name === "AssignStatement") {
		const op = kids.findIndex((c) => c.name === "AssignOp");
		boundNames(op === -1 ? [] : kids.slice(0, op).filter((c) => c.name !== "TypeDef"), text, into);
	}
	if (node.name === "FunctionDefinition" || node.name === "ClassDefinition") {
		const name = kids.find((c) => c.name === "VariableName");
		if (name !== undefined) into.add(slice(text, name));
	}
	if (node.name === "ImportStatement") boundNames(kids, text, into);
	loopAndAliasTargets(kids, text, into);
}

/** Every name bound in a function's own scope (nested scopes excluded). */
export function localNames(
	body: Node | undefined,
	params: readonly ParamFact[],
	text: string,
): string[] {
	const names = new Set(params.map((param) => param.name));
	if (body !== undefined) walkOwn(body, (node) => bindingsOf(node, text, names));
	return [...names].sort();
}

/** A body that does nothing: pass, an ellipsis, a docstring, or an unimplemented raise. */
export function isStubBody(
	own: readonly Node[],
	decorators: readonly string[],
	raised: readonly string[],
): boolean {
	if (decorators.some((d) => d === "abstractmethod" || d === "abc.abstractmethod")) return true;
	const [only] = own;
	if (own.length === 0) return true;
	if (own.length !== 1 || only === undefined) return false;
	return (
		only.name === "PassStatement" ||
		(only.name === "ExpressionStatement" && only.children[0]?.name === "Ellipsis") ||
		(only.name === "RaiseStatement" && raised.includes("NotImplementedError"))
	);
}
