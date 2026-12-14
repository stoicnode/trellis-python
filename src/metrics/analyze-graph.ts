/**
 * Dependency-graph analysis over the shared syntax inventory (SPEC §5.4,
 * trellis-d214).
 *
 * {@link analyzeDependencyGraph} resolves every import site of every
 * classified file ({@link collectImportSites} over the one shared parse;
 * {@link createGraphResolver} over local files/configuration only) into the
 * typed, versioned {@link DependencyGraph} — the graph foundation cycle
 * measurement (trellis-cbde) consumes.
 *
 * Contract outputs:
 *
 * - `graph.files` — node count (every classified file), always `complete`.
 * - `graph.edges.local` — resolved intra-workspace edges; `detail` splits
 *   them by kind and `typeOnly` and counts `out-of-scope` edges (resolved to
 *   real files outside the classified scope).
 * - `graph.edges.external` — external-package edges; `detail` counts the
 *   distinct packages. Externals are recorded, never resolved into
 *   (versioned policy `externalPackages: "recorded-never-resolved"`).
 * - `graph.edges.unresolved` — local-intent edges that failed to resolve;
 *   count and located findings are always retained. The metric is
 *   `incomplete` only when an unknown edge could join two scored nodes;
 *   non-literal `import(expr)` (unresolvable by design, counted in
 *   `detail.unresolvableByDesign`) and Python runtime-selected and absent
 *   targets are observed-only evidence.
 * - Workspace entries whose declared build output is absent resolve through
 *   source (`graph.workspace-source-fallback` finding, `sourceFallbacks`
 *   count in `graph.edges.local` detail).
 *
 * State rules (SPEC §3.3 — the existing analyzer pattern): files with parse
 * diagnostics may hide import sites, so their presence makes every edge
 * metric `incomplete` with partial values and a reason naming the affected
 * file count; `graph.files` stays `complete` (the nodes are known).
 *
 * One `graph.unresolved-import` finding per unresolved edge carries the exact
 * location, specifier, kind, and machine-checkable reason. Determinism:
 * nodes follow the (sorted) inventory, edges follow source order within each
 * file, and every aggregate is sorted — same tree in ⇒ byte-equal graph out
 * (SPEC §3.5).
 */
import type { Finding, MetricValue } from "../contract/index.ts";
import type { SourceInventory } from "../discovery/index.ts";
import { createPythonGraphResolver } from "../python/resolve.ts";
import type { SyntaxInventory } from "../syntax/index.ts";
import { createGraphResolver } from "./graph-resolve.ts";
import {
	blocksCycleScore,
	type DependencyGraph,
	type DependencyGraphAnalysis,
	type ExternalPackage,
	GRAPH_POLICY_VERSION,
	type GraphEdge,
	isUnresolvableByDesign,
} from "./graph-types.ts";

/** True when a workspace entry resolved through source because its declared build output was absent. */
function hasSourceFallback(edge: GraphEdge): boolean {
	return (
		(edge.resolution.status === "local" || edge.resolution.status === "out-of-scope") &&
		edge.resolution.sourceFallback !== undefined
	);
}

/** Count edges by one predicate. */
function countBy(edges: readonly GraphEdge[], keep: (edge: GraphEdge) => boolean): number {
	return edges.filter(keep).length;
}

/** Distinct external packages with edge counts, sorted by name. */
function externalPackages(edges: readonly GraphEdge[]): ExternalPackage[] {
	const counts = new Map<string, number>();
	for (const edge of edges) {
		if (edge.resolution.status === "external") {
			const name = edge.resolution.packageName;
			counts.set(name, (counts.get(name) ?? 0) + 1);
		}
	}
	return [...counts.entries()]
		.map(([name, edgeCount]) => ({ name, edges: edgeCount }))
		.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The shared incompleteness reason, when any (SPEC §3.3). */
function incompletenessReason(unresolved: number, diagnosticFiles: number): string | undefined {
	const parts: string[] = [];
	if (unresolved > 0) {
		parts.push(`${unresolved} local import edge(s) could not be resolved`);
	}
	if (diagnosticFiles > 0) {
		parts.push(
			`${diagnosticFiles} file(s) produced parse diagnostics; their imports may be missing`,
		);
	}
	return parts.length === 0 ? undefined : parts.join("; ");
}

/** One metric's state + optional value under the documented state rules. */
function stateAndValue(
	value: number,
	reason: string | undefined,
): Pick<MetricValue, "state" | "value" | "reason"> {
	return reason === undefined
		? { state: "complete", value }
		: { state: "incomplete", value, reason };
}

/** Emit the graph metric set (ids sorted by the caller). */
function graphMetrics(graph: DependencyGraph, diagnosticFiles: number): MetricValue[] {
	const edges = graph.edges;
	const unresolved = countBy(edges, (edge) => edge.resolution.status === "unresolved");
	const blocking = countBy(edges, blocksCycleScore);
	const localReason = incompletenessReason(0, diagnosticFiles);
	const unresolvedReason = incompletenessReason(blocking, diagnosticFiles);
	const local = edges.filter((edge) => edge.resolution.status === "local");
	const metrics: MetricValue[] = [
		{ id: "graph.files", unit: "count", state: "complete", value: graph.nodes.length },
		{
			id: "graph.edges.local",
			unit: "count",
			...stateAndValue(local.length, localReason),
			detail: {
				typeOnly: countBy(local, (edge) => edge.typeOnly),
				deferred: countBy(local, (edge) => edge.execution?.deferred === true),
				conditional: countBy(local, (edge) => edge.execution?.conditional === true),
				reExports: countBy(local, (edge) => edge.kind === "re-export"),
				dynamic: countBy(local, (edge) => edge.kind === "dynamic"),
				outOfScope: countBy(edges, (edge) => edge.resolution.status === "out-of-scope"),
				sourceFallbacks: countBy(edges, hasSourceFallback),
			},
		},
		{
			id: "graph.edges.external",
			unit: "count",
			...stateAndValue(
				countBy(edges, (edge) => edge.resolution.status === "external"),
				localReason,
			),
			detail: { packages: graph.externals.length },
		},
		{
			id: "graph.edges.unresolved",
			unit: "count",
			...stateAndValue(unresolved, unresolvedReason),
			detail: {
				policyVersion: graph.policyVersion,
				blockingEdges: blocking,
				observedOnlyEdges: unresolved - blocking,
				unresolvableByDesign: countBy(edges, isUnresolvableByDesign),
			},
		},
	];
	return metrics.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Located recognized dynamic calls have a separate observation count and no score weight. */
function observationMetrics(graph: DependencyGraph, syntax: SyntaxInventory): MetricValue[] {
	const sourceSets = new Map(graph.nodes.map((node) => [node.path, node.sourceSet]));
	return (["production", "test"] as const).flatMap((sourceSet) => {
		const dynamic = graph.edges.filter(
			(edge) =>
				edge.kind === "dynamic" &&
				edge.from.endsWith(".py") &&
				sourceSets.get(edge.from) === sourceSet,
		);
		const diagnosticFiles = syntax.files.filter(
			(file) =>
				file.language === "python" && file.sourceSet === sourceSet && file.diagnostics.length > 0,
		).length;
		const reason =
			diagnosticFiles === 0
				? undefined
				: `${diagnosticFiles} ${sourceSet} Python file(s) had parse diagnostics`;
		const detail = { scope: "recognized-python-dynamic-calls", fullRuntimeGraph: false };
		return [
			{
				id: `graph.observation.dynamic.resolved.${sourceSet}`,
				unit: "count" as const,
				...stateAndValue(
					countBy(dynamic, (edge) => edge.resolution.status !== "unresolved"),
					reason,
				),
				detail,
			},
			{
				id: `graph.observation.dynamic.unresolved.${sourceSet}`,
				unit: "count" as const,
				...stateAndValue(
					countBy(dynamic, (edge) => edge.resolution.status === "unresolved"),
					reason,
				),
				detail,
			},
		];
	});
}

/** One `graph.unresolved-import` finding per unresolved edge (SPEC §6.2). */
function unresolvedFindings(edges: readonly GraphEdge[]): Finding[] {
	const findings: Finding[] = [];
	for (const edge of edges) {
		if (edge.resolution.status !== "unresolved") continue;
		const { reason, detail } = edge.resolution;
		findings.push({
			kind: "graph.unresolved-import",
			path: edge.from,
			range: edge.range,
			summary: `unresolved ${edge.kind} '${edge.specifier ?? "(non-literal)"}': ${detail}`,
			facts: {
				specifier: edge.specifier,
				edgeKind: edge.kind,
				typeOnly: edge.typeOnly,
				...(edge.execution === undefined ? {} : edge.execution),
				reason,
			},
		});
	}
	return findings;
}

/** Resolved Python dynamic calls stay located even when no cycle contains them. */
function resolvedDynamicFindings(edges: readonly GraphEdge[]): Finding[] {
	return edges.flatMap((edge) => {
		if (
			edge.kind !== "dynamic" ||
			!edge.from.endsWith(".py") ||
			edge.resolution.status === "unresolved"
		)
			return [];
		const target =
			edge.resolution.status === "external" ? edge.resolution.packageName : edge.resolution.target;
		return [
			{
				kind: "graph.dynamic-import",
				path: edge.from,
				range: edge.range,
				summary: `resolved dynamic import '${edge.specifier}' to ${target}`,
				facts: {
					specifier: edge.specifier,
					resolution: edge.resolution.status,
					target,
					typeOnly: edge.typeOnly,
					...(edge.execution === undefined ? {} : edge.execution),
				},
			},
		];
	});
}

/** Located evidence for every workspace entry resolved through source instead of build output. */
function sourceFallbackFindings(edges: readonly GraphEdge[]): Finding[] {
	return edges.flatMap((edge) => {
		if (
			(edge.resolution.status !== "local" && edge.resolution.status !== "out-of-scope") ||
			edge.resolution.sourceFallback === undefined
		)
			return [];
		const { target, sourceFallback } = edge.resolution;
		return [
			{
				kind: "graph.workspace-source-fallback",
				path: edge.from,
				range: edge.range,
				summary: `workspace entry '${sourceFallback.declared}' is absent; resolved '${edge.specifier}' to source ${target}`,
				facts: {
					specifier: edge.specifier,
					declared: sourceFallback.declared,
					packagePath: sourceFallback.packagePath,
					target,
					edgeKind: edge.kind,
					typeOnly: edge.typeOnly,
				},
			},
		];
	});
}

/** A production dependency on test code stays visible outside the scored graph. */
function productionTestFindings(graph: DependencyGraph): Finding[] {
	const sourceSets = new Map(graph.nodes.map((node) => [node.path, node.sourceSet]));
	return graph.edges.flatMap((edge) => {
		if (
			sourceSets.get(edge.from) !== "production" ||
			edge.resolution.status !== "local" ||
			sourceSets.get(edge.resolution.target) !== "test"
		)
			return [];
		return [
			{
				kind: "graph.production-imports-test",
				path: edge.from,
				range: edge.range,
				summary: `production import depends on test module '${edge.resolution.target}'`,
				facts: { target: edge.resolution.target, edgeKind: edge.kind, typeOnly: edge.typeOnly },
			},
		];
	});
}

/**
 * Resolve the workspace's dependency graph (see the module docblock for the
 * outputs and state rules). Resolution touches local files/configuration
 * only — never the network, never `node_modules`.
 */
export function analyzeDependencyGraph(
	source: SourceInventory,
	syntax: SyntaxInventory,
): DependencyGraphAnalysis {
	const resolver = createGraphResolver(source);
	const pythonResolver = createPythonGraphResolver(source);
	const edges: GraphEdge[] = syntax.files.flatMap((file) =>
		(file.imports ?? []).map((site) => ({
			from: file.path,
			kind: site.kind,
			typeOnly: site.typeOnly,
			...(site.execution === undefined ? {} : { execution: site.execution }),
			specifier: site.specifier,
			range: site.range,
			resolution: (file.language === "python" ? pythonResolver : resolver).resolve(file.path, site),
		})),
	);
	const diagnosticFiles = syntax.files.filter((file) => file.diagnostics.length > 0).length;
	const diagnosticPaths = syntax.files
		.filter((file) => file.diagnostics.length > 0)
		.map((file) => file.path);
	const graph: DependencyGraph = {
		policyVersion: GRAPH_POLICY_VERSION,
		root: syntax.root,
		nodes: syntax.files.map((file) => ({
			path: file.path,
			packagePath: file.packagePath,
			sourceSet: file.sourceSet,
		})),
		edges,
		externals: externalPackages(edges),
		configs: resolver.configs(),
		completeness: "complete",
		diagnosticPaths,
	};
	const metrics = [
		...graphMetrics(graph, diagnosticFiles),
		...observationMetrics(graph, syntax),
	].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	graph.completeness = metrics.some((metric) => metric.state === "incomplete")
		? "incomplete"
		: "complete";
	return {
		graph,
		metrics,
		findings: [
			...unresolvedFindings(edges),
			...resolvedDynamicFindings(edges),
			...sourceFallbackFindings(edges),
			...productionTestFindings(graph),
		],
	};
}
