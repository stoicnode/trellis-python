/** Native advisory APOSD design-review wrapper and its recorded measurement identity. */
import type { EffectiveAposdConfig } from "../contract/index.ts";
import { type AposdAnalysis, analyzeAposd } from "../metrics/aposd.ts";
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
): NativeAnalysisRun<AposdAnalysis> {
	const product = analyzeAposd(syntax, config);
	const scope = nativeScope(syntax, MEASURED_SOURCE_SETS);
	const identityOptions = {
		enabled: config.enabled,
		thresholds: JSON.stringify(APOSD_THRESHOLDS),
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
