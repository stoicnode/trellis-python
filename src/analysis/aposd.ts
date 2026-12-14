/** Native advisory APOSD design-review wrapper and its recorded measurement identity. */
import type { EffectiveAposdConfig } from "../contract/index.ts";
import { type AposdAnalysis, type AposdExtras, analyzeAposd } from "../metrics/aposd.ts";
import { HISTORY_THRESHOLDS } from "../metrics/aposd-history.ts";
import { APOSD_THRESHOLDS } from "../metrics/aposd-types.ts";
import type { SyntaxInventory } from "../syntax/index.ts";
import type { NativeAnalysisRun } from "./native.ts";
import {
	MEASURED_SOURCE_SETS,
	nativeAnalysisIdentity,
	nativeAnalyzerIdentity,
	nativeScope,
} from "./provenance.ts";

/** Opt-in, unscored, Python-only design review over the shared parse. */
export function runAposdAnalysis(
	syntax: SyntaxInventory,
	config: EffectiveAposdConfig,
	extras: AposdExtras = {},
): NativeAnalysisRun<AposdAnalysis> {
	const product = analyzeAposd(syntax, config, extras);
	const scope = nativeScope(syntax, MEASURED_SOURCE_SETS);
	const identityOptions = {
		enabled: config.enabled,
		history: JSON.stringify(config.history),
		// A shallow or missing history reads differently from a full one: deltas across them are not comparable.
		"history-state": extras.history?.state ?? "not-read",
		thresholds: JSON.stringify([APOSD_THRESHOLDS, HISTORY_THRESHOLDS]),
		// Detector revisions: a rule change makes findings from before it incomparable (compare fails closed).
		"pass-through-variable": "v2",
	};
	return {
		product,
		result: {
			provider: nativeAnalyzerIdentity("trellis.aposd", "shared-parse", identityOptions),
			state: scope.outcome.state,
			observedCoverage: scope.outcome.observedCoverage,
			...(scope.outcome.reason === undefined ? {} : { reason: scope.outcome.reason }),
			analysis: nativeAnalysisIdentity(scope, syntax.compilerVersion, identityOptions),
			metrics: product.metrics,
			findings: product.findings,
		},
	};
}
