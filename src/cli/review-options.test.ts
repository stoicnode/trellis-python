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

	test("maps the haiku cache and provider flags and rejects an unknown provider", () => {
		expect(stageOptions({ designReview: true, designReviewCache: "d" }).haiku).toEqual({
			cacheDir: "d",
		});
		expect(
			stageOptions({ haiku: true, haikuCache: "h", haikuProvider: "claude-cli" }).haiku,
		).toEqual({
			cacheDir: "h",
			provider: "claude-cli",
		});
		expect(stageOptions({ haiku: true }).haiku).toEqual({});
		expect(() => stageOptions({ haiku: true, haikuProvider: "gpt" })).toThrow(
			"--haiku-provider must be openrouter or claude-cli, not gpt",
		);
	});

	test("echoes the flag the user typed and validates the provider with the stage off", () => {
		expect(() => stageOptions({ designReviewProvider: "gpt" })).toThrow(
			"--design-review-provider must be",
		);
		expect(() => stageOptions({ haikuProvider: "gpt" })).toThrow("--haiku-provider must be");
		expect(stageOptions({ designReviewProvider: "claude-cli" })).toEqual({});
	});

	test("rejects provider data collection combined with claude-cli", () => {
		expect(() =>
			stageOptions({
				designReview: true,
				designReviewProvider: "claude-cli",
				allowProviderDataCollection: true,
			}),
		).toThrow("OpenRouter setting");
		expect(
			stageOptions({
				designReview: true,
				designReviewProvider: "openrouter",
				allowProviderDataCollection: true,
			}).haiku,
		).toEqual({ provider: "openrouter", allowDataCollection: true });
	});

	test("maps and validates the design-review time budget in minutes", () => {
		expect(stageOptions({ designReview: true, designReviewTimeBudget: "1.5" }).haiku).toEqual({
			timeBudgetMs: 90_000,
		});
		for (const bad of ["0", "-3", "abc"])
			expect(() => stageOptions({ designReview: true, designReviewTimeBudget: bad })).toThrow(
				"positive number of minutes",
			);
	});
});
