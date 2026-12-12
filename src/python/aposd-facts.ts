/**
 * Deterministic Python facts for the APOSD design review (parameters, class
 * membership, public surface, forwarding, parameter use, exception handlers)
 * read off the one shared Lezer parse. Plain data only: the parser tree never
 * leaves the adapter, and nothing here scores or judges.
 */
import type { Tree } from "@lezer/common";
import type { LineKind } from "../syntax/types.ts";
import type { CallableFact, ClassFact, PythonAposdFacts } from "./aposd-fact-types.ts";
import {
	accessorOf,
	forwardOf,
	isDunder,
	isTransparentDecorator,
	selfAttribute,
	singleCall,
} from "./aposd-forward.ts";
import {
	bodyAfterDocstring,
	child,
	isStubBody,
	localNames,
	parseParams,
	slice,
	walkOwn,
} from "./aposd-syntax.ts";
import { handlersOf, paramUses, raisedIn } from "./aposd-uses.ts";
import { lineStarts, type Node, nodeFromCursor, range } from "./tree.ts";

export type * from "./aposd-fact-types.ts";

interface Frame {
	kind: "class" | "function";
	name: string;
	index: number;
}

interface Ctx {
	text: string;
	starts: readonly number[];
	lineKinds: readonly LineKind[];
	callables: CallableFact[];
	classes: ClassFact[];
	tries: PythonAposdFacts["tries"];
	attributes: Map<number, Set<string>>;
	containers: Map<number, Set<string>>;
}

function isPublicName(name: string): boolean {
	return !name.startsWith("_") || isDunder(name);
}

function ownerKey(frames: readonly Frame[], kind: Frame["kind"], name: string): string {
	return [...frames.map((f) => `${f.kind}:${f.name}`), `${kind}:${name}`].join("/");
}

function nearestCallable(frames: readonly Frame[]): number | null {
	return [...frames].reverse().find((f) => f.kind === "function")?.index ?? null;
}

/** Property setters and deleters share the getter's name; the role keeps their owner keys distinct. */
function accessorRole(name: string, decorators: readonly string[]): string {
	const role = decorators.find((d) => d === `${name}.setter` || d === `${name}.deleter`);
	return role === undefined ? name : `${name}@${role.slice(name.length + 1)}`;
}

function nameOf(node: Node, text: string): string {
	const name = child(node, "VariableName");
	return name === undefined ? "(anonymous)" : slice(text, name);
}

function decoratorText(decorator: Node, text: string): string {
	const parts = decorator.children.filter((part) => part.name !== "At");
	const call = parts.findIndex((part) => part.name === "ArgList");
	return (call === -1 ? parts : parts.slice(0, call)).map((part) => slice(text, part)).join("");
}

function returnAnnotation(node: Node, text: string): string | null {
	const def = node.children.find((c) => c.name === "TypeDef");
	const first = def?.children.find((c) => c.name !== ":" && c.name !== "->");
	return def === undefined || first === undefined ? null : text.slice(first.from, def.to).trim();
}

const CONTAINER_LITERALS = new Set([
	"ArrayExpression",
	"DictionaryExpression",
	"SetExpression",
	"ArrayComprehensionExpression",
	"DictionaryComprehensionExpression",
	"SetComprehensionExpression",
]);
const CONTAINER_FACTORIES = new Set([
	"list",
	"dict",
	"set",
	"deque",
	"defaultdict",
	"OrderedDict",
	"Counter",
]);

/** Whether an assignment statement stores a list/dict/set literal, comprehension or container call. */
function assignsContainer(statement: Node, text: string): boolean {
	const op = statement.children.findIndex((c) => c.name === "AssignOp");
	const value = op === -1 ? undefined : statement.children[op + 1];
	if (value === undefined) return false;
	if (CONTAINER_LITERALS.has(value.name)) return true;
	const callee = value.name === "CallExpression" ? value.children[0] : undefined;
	return (
		callee !== undefined && CONTAINER_FACTORIES.has(slice(text, callee).split(".").at(-1) ?? "")
	);
}

/** Positional base expressions; `metaclass=...` and `*`/`**` arguments are not bases. */
function baseExpressions(args: Node | undefined, text: string): string[] {
	const groups: Node[][] = [[]];
	for (const part of args?.children ?? []) {
		if (part.name === "(" || part.name === ")") continue;
		if (part.name === ",") groups.push([]);
		else groups.at(-1)?.push(part);
	}
	return groups
		.filter((g) => g.length === 1 && g[0] !== undefined)
		.map((g) => slice(text, g[0] as Node));
}

/** The `metaclass=...` keyword of a class definition, which is not a base. */
function metaclassOf(args: Node | undefined, text: string): string | null {
	const kids = args?.children ?? [];
	const at = kids.findIndex(
		(c, i) =>
			c.name === "AssignOp" &&
			kids[i - 1] !== undefined &&
			slice(text, kids[i - 1] as Node) === "metaclass",
	);
	const value = at === -1 ? undefined : kids[at + 1];
	return value === undefined ? null : slice(text, value);
}

function addClass(ctx: Ctx, node: Node, frames: readonly Frame[]): Frame {
	const name = nameOf(node, ctx.text);
	const index = ctx.classes.length;
	const insideFunction = frames.some((f) => f.kind === "function");
	ctx.classes.push({
		index,
		name,
		ownerKey: ownerKey(frames, "class", name),
		range: range(ctx.starts, node.from, node.to),
		bases: baseExpressions(child(node, "ArgList"), ctx.text),
		metaclass: metaclassOf(child(node, "ArgList"), ctx.text),
		isPublic: isPublicName(name) && !insideFunction && frames.every((f) => isPublicName(f.name)),
		parentCallable: nearestCallable(frames),
		attributes: [],
		containerAttributes: [],
	});
	const names = new Set<string>();
	const containers = new Set<string>();
	ctx.attributes.set(index, names);
	ctx.containers.set(index, containers);
	for (const statement of child(node, "Body")?.children ?? []) {
		const target = statement.name === "AssignStatement" ? statement.children[0] : undefined;
		if (target?.name !== "VariableName") continue;
		names.add(slice(ctx.text, target));
		if (assignsContainer(statement, ctx.text)) containers.add(slice(ctx.text, target));
	}
	return { kind: "class", name, index };
}

function collectSelfAttributes(ctx: Ctx, body: Node, receiver: string, classIndex: number): void {
	walkOwn(body, (node) => {
		if (node.name !== "AssignStatement" && node.name !== "UpdateStatement") return;
		const end = node.children.findIndex((c) => c.name === "AssignOp" || c.name === "UpdateOp");
		for (const part of node.children.slice(0, end === -1 ? undefined : end)) {
			const attribute = selfAttribute(part, ctx.text, receiver);
			if (attribute === null) continue;
			ctx.attributes.get(classIndex)?.add(attribute);
			if (node.name === "AssignStatement" && assignsContainer(node, ctx.text))
				ctx.containers.get(classIndex)?.add(attribute);
		}
	});
}

function addFunction(
	ctx: Ctx,
	node: Node,
	frames: readonly Frame[],
	decorators: readonly string[],
): Frame {
	const { text } = ctx;
	const name = nameOf(node, text);
	const params = parseParams(child(node, "ParamList"), text);
	const enclosing = frames.at(-1);
	const classIndex = enclosing?.kind === "class" ? enclosing.index : null;
	const receiver =
		classIndex !== null && !decorators.includes("staticmethod") ? (params[0]?.name ?? null) : null;
	const body = child(node, "Body");
	const own = bodyAfterDocstring(body);
	const call = singleCall(own.length === 1 ? own[0] : undefined);
	const opaque = decorators.some((d) => !isTransparentDecorator(d));
	const nested = nearestCallable(frames) !== null;
	// Closures (decorator wrappers, callbacks) forward by design; only definitions are judged.
	const forwarder = call !== null && !opaque && !isDunder(name) && !nested;
	const span = range(ctx.starts, node.from, node.to);
	const raisedNames = raisedIn(body, text);
	const index = ctx.callables.length;
	ctx.callables.push({
		index,
		name,
		ownerKey: ownerKey(frames, "function", accessorRole(name, decorators)),
		range: span,
		classIndex,
		parentCallable: nearestCallable(frames),
		decorators: [...decorators],
		isAsync: node.children.some((c) => c.name === "async"),
		isPublic: isPublicName(name) && frames.every((f) => f.kind === "class" && isPublicName(f.name)),
		params,
		returnAnnotation: returnAnnotation(node, text),
		sloc: ctx.lineKinds.slice(span.start.line - 1, span.end.line).filter((k) => k === "code")
			.length,
		raised: raisedNames,
		forward: forwarder ? forwardOf(call, params, receiver, text) : null,
		accessor: accessorOf(name, decorators, params, own, text, receiver),
		paramUses: body === undefined ? [] : paramUses(body, params, receiver, text),
		locals: localNames(body, params, text),
		stub: isStubBody(own, decorators, raisedNames),
	});
	if (classIndex !== null && receiver !== null && body !== undefined)
		collectSelfAttributes(ctx, body, receiver, classIndex);
	return { kind: "function", name, index };
}

function visit(
	ctx: Ctx,
	node: Node,
	frames: readonly Frame[],
	decorators: readonly string[],
): void {
	if (node.name === "DecoratedStatement") {
		const decs = node.children
			.filter((c) => c.name === "Decorator")
			.map((c) => decoratorText(c, ctx.text));
		for (const part of node.children) if (part.name !== "Decorator") visit(ctx, part, frames, decs);
		return;
	}
	let inner = frames;
	if (node.name === "ClassDefinition") inner = [...frames, addClass(ctx, node, frames)];
	else if (node.name === "FunctionDefinition")
		inner = [...frames, addFunction(ctx, node, frames, decorators)];
	else if (node.name === "TryStatement") {
		const callable = nearestCallable(frames);
		ctx.tries.push({
			range: range(ctx.starts, node.from, node.to),
			callable,
			handlers: handlersOf(node, ctx.text, ctx.starts, callable),
		});
	}
	for (const part of node.children) visit(ctx, part, inner, []);
}

/** Extract the APOSD fact base from one parsed Python file. */
export function pythonAposdFacts(
	tree: Tree,
	text: string,
	lineKinds: readonly LineKind[],
): PythonAposdFacts {
	const ctx: Ctx = {
		text,
		starts: lineStarts(text),
		lineKinds,
		callables: [],
		classes: [],
		tries: [],
		attributes: new Map(),
		containers: new Map(),
	};
	visit(ctx, nodeFromCursor(tree.cursor()), [], []);
	for (const cls of ctx.classes) {
		cls.attributes = [...(ctx.attributes.get(cls.index) ?? [])].filter(isPublicName).sort();
		cls.containerAttributes = [...(ctx.containers.get(cls.index) ?? [])].sort();
	}
	return { callables: ctx.callables, classes: ctx.classes, tries: ctx.tries };
}
