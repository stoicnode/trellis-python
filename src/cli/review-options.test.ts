import { describe, expect, test } from "bun:test";
import { stageOptions } from "./review.ts";

describe("review stage options", () => {
	test("maps neutral flags and their legacy aliases to the same stage requests", () => {
		expect(stageOptions({ decisions: true, designReview: true })).toEqual({ jev: {}, haiku: {} });
		expect(stageOptions({ jev: true, haiku: true })).toEqual({ jev: {}, haiku: {} });
		expect(stageOptions({ decisionsDryRun: true, haikuDryRun: true })).toEqual({
			jev: { dryRun: true },
			haiku: { dryRun: true },
		});
		expect(stageOptions({ jevCache: "c" })).toEqual({});
		expect(stageOptions({ jev: true, jevCache: "c" }).jev).toEqual({ cacheDir: "c" });
		expect(stageOptions({ decisionsCache: "n", decisions: true }).jev).toEqual({ cacheDir: "n" });
	});

	test("denies provider data collection unless the caller allows it", () => {
		expect(stageOptions({ decisions: true }).jev).not.toHaveProperty("allowDataCollection");
		expect(
			stageOptions({ decisions: true, designReview: true, allowProviderDataCollection: true }),
		).toEqual({ jev: { allowDataCollection: true }, haiku: { allowDataCollection: true } });
	});
});
