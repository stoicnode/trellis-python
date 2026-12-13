/** Outcome, logging and translation facts of one except-handler body (plain data, no judgement). */
import type { HandlerFact } from "./aposd-fact-types.ts";
import { slice, walkOwn } from "./aposd-syntax.ts";
import type { Node } from "./tree.ts";

export const LOG_METHODS = new Set([
	"debug",
	"info",
	"warning",
	"warn",
	"error",
	"exception",
	"critical",
	"fatal",
	"log",
	"print_exc",
]);

/** Word segments of a receiver that mark it as a logger (`self._logger`, `log`, `logging`), not `catalog`. */
const LOG_WORDS = new Set(["log", "logger", "logging"]);

const LITERALS = new Set(["String", "FormatString", "ContinuedString", "Number"]);

const maskOf = (name: string): string => (name === "Number" ? "$n" : "$s");

/** Whitespace-joined leaf tokens; comments dropped, the bound name masked, optionally literals too. */
export function normalizedKey(
	nodes: readonly Node[],
	text: string,
	bound: string | null,
	options: { maskLiterals?: boolean } = {},
): string {
	const tokens: string[] = [];
	const go = (current: Node): void => {
		if (current.name === "Comment") return;
		if (options.maskLiterals === true && LITERALS.has(current.name)) {
			tokens.push(maskOf(current.name));
			return;
		}
		if (current.children.length > 0) {
			for (const part of current.children) go(part);
			return;
		}
		const value = slice(text, current);
		tokens.push(
			bound !== null && current.name === "VariableName" && value === bound ? "$e" : value,
		);
	};
	for (const node of nodes) go(node);
	return tokens.join(" ");
}

/** Calls made in a node's own scope; nested defs and lambdas are not entered. */
export function countCalls(body: Node): number {
	let calls = 0;
	walkOwn(body, (node) => {
		if (node.name === "CallExpression") calls += 1;
	});
	return calls;
}

function singleExpressionCall(statement: Node): Node | null {
	const only = statement.name === "ExpressionStatement" ? statement.children[0] : undefined;
	return only?.name === "CallExpression" ? only : null;
}

/** A statement that only logs: `log.info(...)`, `logger.exception(...)`, `print(...)`, `traceback.print_exc()`. */
function isLogStatement(statement: Node, text: string): boolean {
	const target = singleExpressionCall(statement)?.children[0];
	if (target?.name === "VariableName") return slice(text, target) === "print";
	if (target?.name !== "MemberExpression" || target.children.length !== 3) return false;
	const method = slice(text, target.children[2] as Node);
	const receiver = slice(text, target.children[0] as Node).toLowerCase();
	const segments = receiver.split(/[^a-z0-9]+/);
	return (
		LOG_METHODS.has(method) &&
		(segments.some((part) => LOG_WORDS.has(part)) ||
			receiver === "warnings" ||
			receiver === "traceback")
	);
}

function raisedCallee(statement: Node | undefined, text: string): string | null {
	if (statement?.name !== "RaiseStatement") return null;
	const value = statement.children.find((c) => c.name !== "raise" && c.name !== "from");
	const callee = value?.name === "CallExpression" ? value.children[0] : undefined;
	return callee === undefined ? null : slice(text, callee);
}

function readsName(body: Node, name: string | null, text: string): boolean {
	if (name === null) return false;
	let found = false;
	const go = (node: Node): void => {
		if (node.name === "VariableName" && slice(text, node) === name) found = true;
		for (const part of node.children) go(part);
	};
	go(body);
	return found;
}

type Extras = Pick<
	HandlerFact,
	| "logStatements"
	| "nonLogCalls"
	| "usesBound"
	| "outcomeKey"
	| "maskedKey"
	| "raisedName"
	| "bareReraise"
>;

/** Logging, outcome and translation facts of one handler body. */
export function handlerExtras(
	body: Node,
	statements: readonly Node[],
	bound: string | null,
	text: string,
): Extras {
	const logs = statements.filter((statement) => isLogStatement(statement, text));
	const loggedCalls = logs.reduce((sum, statement) => sum + countCalls(statement), 0);
	const outcome = statements.filter(
		(statement) => statement.name !== "PassStatement" && !logs.includes(statement),
	);
	const last = statements.at(-1);
	const bare =
		last?.name === "RaiseStatement" &&
		last.children.every((c) => c.name === "raise") &&
		logs.length > 0 &&
		logs.length === statements.length - 1;
	return {
		logStatements: logs.length,
		nonLogCalls: countCalls(body) - loggedCalls,
		usesBound: readsName(body, bound, text),
		outcomeKey: normalizedKey(outcome, text, bound),
		maskedKey: normalizedKey([body], text, bound, { maskLiterals: true }),
		raisedName: statements.length === 1 ? raisedCallee(statements[0], text) : null,
		bareReraise: bare,
	};
}
