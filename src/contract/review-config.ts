/** Declarative `review.rules` configuration (SPEC §6.5): data only, never executable. */
import { z } from "zod";

export const OUTCOMES = ["dismiss", "non-blocking", "blocking", "ask-jev", "ask-agent"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const predicateSchema = z.strictObject({
	/** Dotted path into the finding's `facts`. */
	fact: z.string().min(1),
	op: z.enum(["eq", "neq", "gte", "lte", "gt", "lt", "in", "truthy", "falsy", "nonempty"]),
	value: z.unknown().optional(),
});
export type Predicate = z.infer<typeof predicateSchema>;

export const ruleSchema = z
	.strictObject({
		id: z.string().min(1),
		kind: z.string().min(1),
		when: z.array(predicateSchema).default([]),
		/** Each exception must name its evidence fact; one that cannot show it does not apply. */
		unless: z.array(predicateSchema).default([]),
		outcome: z.enum(OUTCOMES),
		/** Concrete-cost sentence with `{fact}` placeholders; mandatory for `blocking`. */
		cost: z.string().min(1).optional(),
	})
	.superRefine((rule, ctx) => {
		if (rule.outcome === "blocking" && rule.cost === undefined)
			ctx.addIssue({
				code: "custom",
				path: ["cost"],
				message: "a blocking rule needs a cost template",
			});
	});
export type ReviewRule = z.infer<typeof ruleSchema>;

export const reviewConfigSchema = z.strictObject({
	rules: z.array(ruleSchema).optional(),
	/** Most decision packets one review run asks a model about; the rest are listed as not asked. */
	maxDecisionPackets: z.number().int().min(1).optional(),
});
export type ReviewConfig = z.infer<typeof reviewConfigSchema>;
