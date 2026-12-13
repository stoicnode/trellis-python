/**
 * Shallow-module detector (APOSD "classes should be deep"): a public class whose methods mostly
 * hand the work to something else. One rule, S1 pass-through class, always advisory (see
 * PROMOTION_BAR). Test sources are skipped, as are opaque classes (class decorators, attribute
 * hooks) and namespaces of static methods.
 */
import type { Finding } from "../contract/index.ts";
import type { ClassFact } from "../python/aposd-facts.ts";
import { isDunder } from "../python/aposd-forward.ts";
import {
	type ClassIndex,
	inheritsInterface,
	isDataClass,
	isInterfaceClass,
} from "./aposd-bases.ts";
import { closureOf, decisionsOf } from "./aposd-closure.ts";
import {
	type ClassScope,
	interfaceOf,
	isNamespace,
	isOpaque,
	isRecord,
	type PassThrough,
	passThroughMethods,
} from "./aposd-pass-through.ts";
import { type ShallowFacts, shallowFacts, shallowTriage } from "./aposd-shallow-triage.ts";
import { shallowSpans } from "./aposd-triage-spans.ts";
import {
	ADVISORY,
	APOSD_THRESHOLDS,
	type AposdFile,
	baseFacts,
	type Confidence,
	methodsOf,
	ownerCounts,
	ownerFacts,
	round3,
	type Triage,
} from "./aposd-types.ts";

const STANDALONE_BASE = /^(?:object|(?:[A-Za-z_][A-Za-z0-9_]*\.)*Generic(?:\[.*\])?)$/s;

interface Witness {
	rule: "S1";
	confidence: Confidence;
	members: { name: string; form: string; startLine: number; endLine: number }[];
}

/** Defines every public method of a same-file Protocol/ABC that has at least two. */
function conformsToInterface(file: AposdFile, cls: ClassFact, names: ReadonlySet<string>): boolean {
	return file.facts.classes.some((other) => {
		if (other === cls || !isInterfaceClass({ file, cls: other })) return false;
		const required = methodsOf(file, other).filter((fn) => fn.isPublic && !isDunder(fn.name));
		return required.length >= 2 && required.every((fn) => names.has(fn.name));
	});
}

function scopeOf(file: AposdFile, cls: ClassFact): ClassScope {
	const members = methodsOf(file, cls);
	const iface = interfaceOf(members);
	return {
		file,
		cls,
		members,
		interface: iface,
		standalone: cls.metaclass === null && cls.bases.every((base) => STANDALONE_BASE.test(base)),
		record: isRecord(cls) || isDataClass(cls),
		conformer: conformsToInterface(file, cls, new Set(members.map((fn) => fn.name))),
		opaque: isOpaque(cls, members),
		namespace: isNamespace(members),
	};
}

function eligible(scope: ClassScope, index: ClassIndex, exceptions: ReadonlySet<string>): boolean {
	const { cls, file } = scope;
	return (
		cls.isPublic &&
		cls.parentCallable === null &&
		!cls.ownerKey.includes("/") &&
		!exceptions.has(cls.name) &&
		!isDataClass(cls) &&
		!scope.opaque &&
		!scope.namespace &&
		!inheritsInterface(index, { file, cls }) &&
		!index.hasSubclass(cls.name) &&
		scope.interface.length >= APOSD_THRESHOLDS.shallowMinMethods
	);
}

interface Measure {
	interfaceSize: number;
	pass: PassThrough[];
	decisions: number;
	restDecisions: number;
}

function measure(scope: ClassScope): Measure {
	const pass = passThroughMethods(scope);
	const decisions = decisionsOf(closureOf(scope.file, scope.cls));
	return {
		interfaceSize: scope.interface.length,
		pass,
		decisions,
		// A mirror may default arguments with branches; those hide something, so they stay in the rest.
		restDecisions:
			decisions - decisionsOf(pass.filter((pt) => pt.form !== "PT2").map((pt) => pt.fn)),
	};
}

function members(pass: readonly PassThrough[]): Witness["members"] {
	return pass
		.map((pt) => ({
			name: pt.fn.name,
			form: pt.form,
			startLine: pt.fn.range.start.line,
			endLine: pt.fn.range.end.line,
		}))
		.sort((a, b) => a.startLine - b.startLine);
}

function witnesses(m: Measure): Witness[] {
	const size = m.interfaceSize;
	const share = APOSD_THRESHOLDS.shallowDecisionsPerMethod;
	const fires =
		m.pass.length >= APOSD_THRESHOLDS.shallowPassThroughMin &&
		m.pass.length / size >= APOSD_THRESHOLDS.shallowPassThroughShare &&
		m.restDecisions / size <= share;
	return fires ? [{ rule: "S1", confidence: ADVISORY, members: members(m.pass) }] : [];
}

/** Everything triage learned about one eligible class, whatever band it landed in. */
export interface ShallowRecord {
	path: string;
	className: string;
	triage: Triage;
	facts: ShallowFacts;
	finding: Finding | null;
}

function toFinding(
	scope: ClassScope,
	m: Measure,
	found: readonly Witness[],
	triage: Triage,
	facts: ShallowFacts,
	owners: Map<string, number>,
): Finding {
	const { cls, file } = scope;
	const flagged = triage.band === "flag";
	const packet = shallowSpans(scope, m.pass);
	return {
		kind: "aposd.shallow-module",
		path: file.file.path,
		range: cls.range,
		summary: flagged
			? `class ${cls.name}: ${m.pass.length} of ${m.interfaceSize} public methods only hand the work to something else`
			: `class ${cls.name}: ${m.interfaceSize} public methods; routed to a model to judge whether the class hides anything from its callers (${triage.bands.join(", ")})`,
		facts: {
			...baseFacts(file),
			...ownerFacts(cls.ownerKey, owners),
			unitKind: "class",
			confidence: ADVISORY,
			rules: found.map((w) => w.rule),
			witnesses: found,
			publicMethods: m.interfaceSize,
			passThroughMethods: m.pass.length,
			decisions: m.decisions,
			restDecisions: m.restDecisions,
			minPassThroughMethods: APOSD_THRESHOLDS.shallowPassThroughMin,
			minPassThroughShare: APOSD_THRESHOLDS.shallowPassThroughShare,
			maxDecisionsPerMethod: APOSD_THRESHOLDS.shallowDecisionsPerMethod,
			advisoryOnly: "depth flags candidates; length is never penalised",
			triage: triage.band,
			triageBands: triage.bands,
			triagePriority: round3(facts.thinShare * m.interfaceSize),
			shallowFacts: facts,
			packetSpans: packet.spans,
			packetPartial: packet.partial,
		},
	};
}

/** One record per eligible class in a non-test file; exempt classes carry their reason and no finding. */
export function shallowRecords(
	files: readonly AposdFile[],
	index: ClassIndex,
	exceptions: ReadonlySet<string>,
): ShallowRecord[] {
	const records: ShallowRecord[] = [];
	for (const file of files) {
		if (file.sourceSet === "test") continue;
		const owners = ownerCounts(file);
		for (const cls of file.facts.classes) {
			const scope = scopeOf(file, cls);
			if (!eligible(scope, index, exceptions)) continue;
			const m = measure(scope);
			const found = witnesses(m);
			const facts = shallowFacts(scope, m.pass, m.restDecisions);
			const triage = shallowTriage(facts, found.length > 0);
			records.push({
				path: file.file.path,
				className: cls.name,
				triage,
				facts,
				finding:
					triage.band === "exempt" ? null : toFinding(scope, m, found, triage, facts, owners),
			});
		}
	}
	return records;
}

/** One finding per class that triage flags or routes to a model; none for exempt classes. */
export function shallowFindings(
	files: readonly AposdFile[],
	index: ClassIndex,
	exceptions: ReadonlySet<string>,
): Finding[] {
	return shallowRecords(files, index, exceptions).flatMap((r) => (r.finding ? [r.finding] : []));
}
