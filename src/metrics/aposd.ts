/**
 * Deterministic APOSD design review (SPEC §5, advisory): pass-through methods,
 * shallow-module candidates, exception density and pass-through variables for
 * Python over the shared parse. Opt-in, unscored, no model, no Git. Every
 * threshold is an uncalibrated starting value recorded in `APOSD_THRESHOLDS`.
 */

import type { EffectiveAposdConfig, Finding, MetricValue, SourceSet } from "../contract/index.ts";
import { pythonAposdFacts } from "../python/aposd-facts.ts";
import type { SyntaxInventory } from "../syntax/index.ts";
import { ClassIndex } from "./aposd-bases.ts";
import { depthUnits } from "./aposd-depth.ts";
import { exceptionalNames, exceptionCensus, repeatedHandlerFindings } from "./aposd-exceptions.ts";
import { forwardingFindings } from "./aposd-forwarding.ts";
import { densityFindings } from "./aposd-handlers.ts";
import { analyzeHistory, HISTORY_METRICS } from "./aposd-history.ts";
import type { AposdHistory } from "./aposd-history-types.ts";
import { shallowFindings } from "./aposd-shallow.ts";
import { APOSD_THRESHOLDS, type AposdFile } from "./aposd-types.ts";
import { passThroughVariables } from "./aposd-variables.ts";
import type { CloneGroup } from "./duplication.ts";
import type { GraphEdge } from "./graph-types.ts";
import { metric } from "./metric-value.ts";

export { APOSD_THRESHOLDS } from "./aposd-types.ts";

export interface AposdAnalysis {
	metrics: MetricValue[];
	findings: Finding[];
}

const KINDS = [
	["aposd.pass-through-methods", "aposd.pass-through-method"],
	["aposd.pass-through-classes", "aposd.pass-through-class"],
	["aposd.trivial-accessor-classes", "aposd.trivial-accessors"],
	["aposd.shallow-modules", "aposd.shallow-module"],
	["aposd.exception-dense-modules", "aposd.exception-density"],
	["aposd.repeated-handlers", "aposd.repeated-handler"],
	["aposd.pass-through-variables", "aposd.pass-through-variable"],
] as const;

/**
 * Kinds that triage routes: their count metrics count flags only, `-candidates` counts every routed
 * finding. Test sources are never triaged, so the candidate metrics exist for production only.
 */
const TRIAGED = [
	["aposd.shallow-module-candidates", "aposd.shallow-module"],
	["aposd.exception-density-candidates", "aposd.exception-density"],
] as const;
const isTriaged = (kind: string): boolean => TRIAGED.some(([, triaged]) => triaged === kind);

/** Every metric id the analyzer owns (sorted), for the registry declaration. */
export const APOSD_METRICS: readonly string[] = [
	...HISTORY_METRICS,
	...TRIAGED.map(([id]) => `${id}.production`),
	...(["production", "test"] as const).flatMap((set) => [
		...KINDS.map(([id]) => `${id}.${set}`),
		`aposd.pass-through-variables.unconfirmed.${set}`,
		`aposd.depth.units.${set}`,
		`aposd.exception-classes.${set}`,
		`aposd.exception-classes.uncaught.${set}`,
	]),
].sort();

export function fileFacts(inventory: SyntaxInventory): AposdFile[] {
	const out: AposdFile[] = [];
	for (const file of inventory.files) {
		if (file.language !== "python") continue;
		if (file.sourceSet !== "production" && file.sourceSet !== "test") continue;
		out.push({
			file,
			sourceSet: file.sourceSet,
			facts: pythonAposdFacts(file.parserTree, file.text ?? "", file.executableLineKinds),
			commitShare: null,
		});
	}
	return out;
}

function sorted(findings: Finding[]): Finding[] {
	return findings.sort(
		(a, b) =>
			a.kind.localeCompare(b.kind) ||
			a.path.localeCompare(b.path) ||
			a.range.start.line - b.range.start.line,
	);
}

function setMetrics(
	set: SourceSet,
	files: readonly AposdFile[],
	findings: readonly Finding[],
	unconfirmed: number,
	unitCount: number,
): MetricValue[] {
	const diagnostics = files.filter((entry) => entry.file.diagnostics.length > 0).length;
	const reason =
		diagnostics === 0
			? undefined
			: `${diagnostics} ${set} file(s) produced parse diagnostics; APOSD counts are partial`;
	const census = exceptionCensus(files);
	const detail = { scope: "python", thresholds: APOSD_THRESHOLDS };
	const count = (id: string, value: number): MetricValue =>
		metric(`${id}.${set}`, "count", value, reason, { detail });
	const inSet = (kind: string): Finding[] =>
		findings.filter((f) => f.kind === kind && f.facts?.sourceSet === set);
	return [
		...KINDS.map(([id, kind]) =>
			count(id, inSet(kind).filter((f) => !isTriaged(kind) || f.facts?.triage === "flag").length),
		),
		...(set === "production" ? TRIAGED.map(([id, kind]) => count(id, inSet(kind).length)) : []),
		count("aposd.pass-through-variables.unconfirmed", unconfirmed),
		count("aposd.depth.units", unitCount),
		count("aposd.exception-classes", census.classes),
		count("aposd.exception-classes.uncaught", census.uncaught),
	];
}

/** Data the audit hands in: the history snapshot read earlier, graph edges and clone groups. */
export interface AposdExtras {
	history?: AposdHistory;
	edges?: readonly GraphEdge[];
	groups?: readonly CloneGroup[];
}

/** Advisory only: no metric here is a score input. Opt-in via `aposd.enabled`. */
export function analyzeAposd(
	inventory: SyntaxInventory,
	config: EffectiveAposdConfig,
	extras: AposdExtras = {},
): AposdAnalysis {
	if (!config.enabled) return { metrics: [], findings: [] };
	const all = fileFacts(inventory);
	const evidence = analyzeHistory({
		files: all.map((entry) => entry.file.path),
		history: config.history.enabled ? extras.history : undefined,
		edges: extras.edges ?? [],
		groups: extras.groups ?? [],
		config: config.history,
	});
	for (const entry of all) entry.commitShare = evidence.commitShare.get(entry.file.path) ?? null;
	const index = new ClassIndex(all);
	const findings: Finding[] = [...evidence.findings];
	const metrics: MetricValue[] = [...evidence.metrics];
	for (const set of ["production", "test"] as const) {
		const files = all.filter((entry) => entry.sourceSet === set);
		const units = files.flatMap((entry) => depthUnits(entry));
		const exceptions = exceptionalNames(files);
		const mine: Finding[] = [...shallowFindings(files, index, exceptions)];
		let unconfirmed = 0;
		for (const entry of files) {
			mine.push(...forwardingFindings(entry, index), ...repeatedHandlerFindings(entry));
			mine.push(...densityFindings(entry, exceptions));
			const variables = passThroughVariables(entry);
			mine.push(...variables.findings);
			unconfirmed += variables.unconfirmed;
		}
		findings.push(...mine);
		metrics.push(...setMetrics(set, files, mine, unconfirmed, units.length));
	}
	return {
		metrics: metrics.sort((a, b) => a.id.localeCompare(b.id)),
		findings: sorted(findings),
	};
}
