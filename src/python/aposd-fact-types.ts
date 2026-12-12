/** Plain-data shapes of the APOSD Python fact base; no parser nodes appear here. */
import type { Range } from "../contract/index.ts";

export interface ParamFact {
	name: string;
	kind: "positional" | "keyword-only" | "var-positional" | "var-keyword";
	hasDefault: boolean;
	annotation: string | null;
}

export type CalleeRef =
	| { kind: "name"; name: string }
	| { kind: "self-method"; name: string }
	| { kind: "other" };

/** One argument position at a call site; `star` arguments cannot be mapped. */
export type ArgSite =
	| { kind: "positional"; index: number }
	| { kind: "keyword"; name: string }
	| { kind: "star" };

export interface PassSite {
	callee: CalleeRef;
	arg: ArgSite;
}

export interface ParamUse {
	param: string;
	/** Uses other than as a direct call argument: read, branch, attribute access, rebinding, nested scope. */
	otherUses: number;
	passes: PassSite[];
}

export interface ForwardFact {
	/** Source text of the callee expression. */
	target: string;
	/** Source text of the object the call is made on, when there is one. */
	delegate: string | null;
	delegateKind: "self-attribute" | "super" | "function" | "other";
	addsDefaults: boolean;
}

export interface AccessorFact {
	kind: "getter" | "setter";
	property: string;
	attribute: string;
}

export interface HandlerFact {
	range: Range;
	exceptionType: string | null;
	/** Normalized handler body: comments removed and the bound name masked. */
	bodyKey: string;
	statements: number;
	/** The body is a single call: handling already lives in one helper. */
	delegates: boolean;
	calls: number;
	/** The body contains a raise statement in its own scope. */
	reraises: boolean;
	callable: number | null;
}

export interface TryFact {
	range: Range;
	callable: number | null;
	handlers: HandlerFact[];
}

export interface CallableFact {
	index: number;
	name: string;
	/** Scope-qualified key, e.g. `class:A/function:f`; unique only if the file never repeats it. */
	ownerKey: string;
	range: Range;
	classIndex: number | null;
	parentCallable: number | null;
	decorators: string[];
	isAsync: boolean;
	isPublic: boolean;
	params: ParamFact[];
	returnAnnotation: string | null;
	/** Executable lines in the whole range; docstring lines are excluded. */
	sloc: number;
	/** Distinct exception names raised directly in this function's own body. */
	raised: string[];
	forward: ForwardFact | null;
	accessor: AccessorFact | null;
	paramUses: ParamUse[];
	/** Names bound in this function's own scope: parameters, assignments, loops, `with`/`except` targets, nested defs, imports. */
	locals: string[];
	/** Body is only `pass`, `...`, a docstring, `raise NotImplementedError`, or the callable is abstract. */
	stub: boolean;
}

export interface ClassFact {
	index: number;
	name: string;
	ownerKey: string;
	range: Range;
	bases: string[];
	/** The `metaclass=` keyword, which is not a base. */
	metaclass: string | null;
	isPublic: boolean;
	parentCallable: number | null;
	/** Public data attributes: class-level names and `self.x` assignments. */
	attributes: string[];
	/** Attributes assigned a list/dict/set literal, comprehension or container constructor call. */
	containerAttributes: string[];
}

export interface PythonAposdFacts {
	callables: CallableFact[];
	classes: ClassFact[];
	tries: TryFact[];
}
