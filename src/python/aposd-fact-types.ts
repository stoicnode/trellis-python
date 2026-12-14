/** Plain-data shapes of the APOSD Python fact base; no parser nodes appear here. */
import type { Range } from "../contract/index.ts";

/** The receiver of a call that leaves the object: a `self.<attribute>` (or its local alias) or `super()`. */
export type HeldCall = { kind: "self-attribute"; attribute: string } | { kind: "super" };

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

/** A callee a call names: a bare name or a `self.` method. */
export type NamedCallee = Exclude<CalleeRef, { kind: "other" }>;

/** One argument position at a call site; `star` arguments cannot be mapped. */
export type ArgSite =
	| { kind: "positional"; index: number }
	| { kind: "keyword"; name: string }
	| { kind: "star" };

export interface PassSite {
	callee: CalleeRef;
	arg: ArgSite;
	/**
	 * The parameter is the first argument of a plain function, the call takes no other parameter
	 * of this function, and the body keeps working with what comes back.
	 */
	converts: boolean;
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
	/** `proxy` reads `self.<held>.<attribute>`: a depth-2 read through a held object. */
	kind: "getter" | "setter" | "proxy";
	property: string;
	attribute: string;
	/** Declared with `@property` / `@x.setter`; false for a plain `get_x` / `set_x` style method. */
	viaProperty: boolean;
	/** The held attribute a proxy reads through; null for plain getters and setters. */
	held: string | null;
}

/** A body that only re-issues one same-named call on a held object or `super()`. */
export interface MirrorFact {
	target: "super" | "self-attribute";
	/** The `self.<attribute>` the call is made on; null for `super()`. */
	attribute: string | null;
	name: string;
}

/** How `__init__` produced a `self.<attribute>`. */
export interface AttributeOrigin {
	attribute: string;
	kind: "param" | "call" | "other";
	/** Callee text for `call` origins, else null. */
	callee: string | null;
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
	/** Top-level statements that are logging calls. */
	logStatements: number;
	/** Calls in the body outside logging statements. */
	nonLogCalls: number;
	/** The bound exception name is read anywhere in the body. */
	usesBound: boolean;
	/** Body with logging statements and `pass` stripped and the bound name masked; the caught type is ignored. */
	outcomeKey: string;
	/** `bodyKey` with string and number literals masked. */
	maskedKey: string;
	/** The single statement is `raise X(...)`: the callee text of X. */
	raisedName: string | null;
	/** Only logging statements followed by a bare `raise`. */
	bareReraise: boolean;
}

/** A `with suppress(...)` statement. */
export interface SuppressFact {
	range: Range;
	types: string[];
	callable: number | null;
	/** It is the function's entire body (after a docstring). */
	wholeFunction: boolean;
}

export interface TryFact {
	range: Range;
	callable: number | null;
	/** It is the function's entire body (after a docstring). */
	wholeFunction: boolean;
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
	mirror: MirrorFact | null;
	/** Bare names read anywhere in the body, nested scopes included; sorted. */
	refs: string[];
	/** Distinct callees of the calls in this function's own scope (`name` and `self-method` kinds only), sorted. */
	calls: NamedCallee[];
	/** Held receivers of the calls in this function's own scope (stored attributes, `super()`), sorted. */
	heldCalls: HeldCall[];
	/** Raise statements in this function's own scope outside except handlers. */
	raiseSites: number;
	/** Branching decisions in the whole body (nested scopes included) excluding `and`/`or`. */
	decisions: number;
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
	decorators: string[];
	/** Origins of `self.<x>` assignments made in `__init__`. */
	attributeOrigins: AttributeOrigin[];
}

export interface PythonAposdFacts {
	callables: CallableFact[];
	classes: ClassFact[];
	tries: TryFact[];
	suppresses: SuppressFact[];
}
