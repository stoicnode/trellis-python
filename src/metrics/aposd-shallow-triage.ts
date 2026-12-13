/**
 * Deterministic triage of shallow-module candidates: computes the facts a number can decide, drops
 * classes whose shape is dictated from outside, flags the strict forwarder shape (S1) and routes the
 * narrow ambiguous bands (M1 thin uniform, M2 narrow forwarder, M3 boilerplate forwarder) to a model.
 * Nothing here judges whether a class hides anything: that question is left to the review stage.
 */

import type { CallableFact } from "../python/aposd-facts.ts";
import { closureOf } from "./aposd-closure.ts";
import {
	type ClassScope,
	definedInFile,
	type PassThrough,
	storedAttribute,
} from "./aposd-pass-through.ts";
import { round3, sumBy, APOSD_THRESHOLDS as T, type Triage } from "./aposd-types.ts";

export interface ShallowFacts {
	publicMethods: number;
	passThroughMethods: number;
	passShare: number;
	thinMethods: number;
	thinShare: number;
	delegatingMethods: number;
	delegatingShare: number;
	restDecisions: number;
	decisionsPerMethod: number;
	interfaceSloc: number;
	closureSloc: number;
	hiddenSloc: number;
	interfaceParams: number;
	depthRatio: number;
	standalone: boolean;
	record: boolean;
	conformer: boolean;
	superForwardShare: number;
}

const isThin = (fn: CallableFact): boolean => fn.decisions === 0 && fn.sloc <= T.triageThinSloc;

/**
 * A call held through the class: a stored `self.<attribute>` (also via subscript or a local alias),
 * or `super()`. Operations on a container the class fills are its own state, not a held collaborator;
 * imports, constructors, builtins and parameters are never held.
 */
function heldOutside(scope: ClassScope, fn: CallableFact): boolean {
	return fn.heldCalls.some(
		(held) =>
			held.kind === "super" ||
			(storedAttribute(scope, held.attribute) &&
				!scope.cls.containerAttributes.includes(held.attribute)),
	);
}

/** Calls another method of the class or a private module helper, so it does work of its own. */
function callsOwn(scope: ClassScope, fn: CallableFact): boolean {
	return fn.calls.some((call) =>
		call.kind === "self-method"
			? scope.members.some((member) => member.name === call.name)
			: call.name.startsWith("_") && definedInFile(scope.file, call.name),
	);
}

const isDelegating = (scope: ClassScope, fn: CallableFact): boolean =>
	heldOutside(scope, fn) && !callsOwn(scope, fn);

/** Receiver parameters (`self`, `cls`) are not part of what a caller passes. */
const callerParams = (fn: CallableFact): number =>
	Math.max(0, fn.params.length - (fn.decorators.includes("staticmethod") ? 0 : 1));

export function shallowFacts(
	scope: ClassScope,
	pass: readonly PassThrough[],
	restDecisions: number,
): ShallowFacts {
	const size = scope.interface.length;
	const interfaceSloc = sumBy(scope.interface, (fn) => fn.sloc);
	const closureSloc = sumBy(closureOf(scope.file, scope.cls), (fn) => fn.sloc);
	const interfaceParams = sumBy(scope.interface, callerParams);
	const thin = scope.interface.filter(isThin).length;
	const delegating = scope.interface.filter((fn) => isDelegating(scope, fn)).length;
	return {
		publicMethods: size,
		passThroughMethods: pass.length,
		passShare: round3(pass.length / size),
		thinMethods: thin,
		thinShare: round3(thin / size),
		delegatingMethods: delegating,
		delegatingShare: round3(delegating / size),
		restDecisions,
		decisionsPerMethod: round3(restDecisions / size),
		interfaceSloc,
		closureSloc,
		hiddenSloc: closureSloc - interfaceSloc,
		interfaceParams,
		depthRatio: round3(closureSloc / (size + interfaceParams)),
		standalone: scope.standalone,
		record: scope.record,
		conformer: scope.conformer,
		superForwardShare: round3(pass.filter((pt) => pt.superCall).length / size),
	};
}

function exemptReason(facts: ShallowFacts): string | null {
	if (!facts.standalone && facts.superForwardShare < T.triageSuperForwardShare)
		return "external-base";
	if (facts.conformer && facts.passShare < T.triageConformerShare) return "interface-conformer";
	if (facts.record && facts.passThroughMethods === 0) return "record";
	return null;
}

/** The needs-model bands a non-flagged class meets. */
function modelBands(facts: ShallowFacts): string[] {
	const quiet = facts.decisionsPerMethod <= T.shallowDecisionsPerMethod;
	const small = facts.hiddenSloc <= facts.interfaceSloc;
	const bands: string[] = [];
	if (
		facts.publicMethods >= T.triageThinMinMethods &&
		facts.thinShare >= T.triageThinShare &&
		quiet &&
		small
	)
		bands.push("M1");
	if (
		facts.publicMethods === T.triageNarrowMethods &&
		facts.passThroughMethods === facts.publicMethods &&
		facts.restDecisions === 0
	)
		bands.push("M2");
	if (facts.delegatingShare >= T.triageDelegatingShare && quiet && small) bands.push("M3");
	return bands;
}

/** `s1` is whether the strict forwarder rule fired on the already-measured class. */
export function shallowTriage(facts: ShallowFacts, s1: boolean): Triage {
	const reason = exemptReason(facts);
	// S1 and an exemption never coincide: in a subclass only `super()` forwards count, so S1 there
	// already implies a super-forward share above the external-base bar; S1 needs a pass share the
	// conformer bar accepts and at least three forwards, which a record exemption requires none of.
	if (reason !== null) return { band: "exempt", bands: [], reason };
	if (s1) return { band: "flag", bands: ["S1"], reason: null };
	const bands = modelBands(facts);
	return bands.length > 0
		? { band: "needs-model", bands, reason: null }
		: { band: "exempt", bands: [], reason: "no-band" };
}
