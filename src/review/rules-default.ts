/**
 * The bundled rule table. Every threshold is uncalibrated and the evidence for
 * these findings (file-level co-change, textual forwarding) cannot prove a
 * blocking cost sentence, so nothing here blocks: the design-note gate is the
 * only default blocker. A repository opts into stricter rules with
 * `review.rules` (which replaces this table).
 */
import { type Rule, ruleSchema } from "./rules.ts";

const rules: Rule[] = [
	{
		id: "clone-shared-rule",
		kind: "aposd.clone-co-change",
		when: [{ fact: "verdict", op: "eq", value: "shared-rule" }],
		unless: [],
		outcome: "non-blocking",
	},
	{
		id: "clone-undetermined",
		kind: "aposd.clone-co-change",
		when: [],
		unless: [],
		outcome: "ask-jev",
	},
	{
		id: "pass-through-method-interface",
		kind: "aposd.pass-through-method",
		when: [],
		unless: [
			{ fact: "overridesWorkspaceBase", op: "truthy" },
			{ fact: "overridesLocalBase", op: "truthy" },
		],
		outcome: "non-blocking",
	},
	{
		id: "pass-through-method-dismissed-interface",
		kind: "aposd.pass-through-method",
		when: [{ fact: "overridesWorkspaceBase", op: "truthy" }],
		unless: [],
		outcome: "dismiss",
	},
	{
		id: "pass-through-method-dismissed-local-interface",
		kind: "aposd.pass-through-method",
		when: [{ fact: "overridesLocalBase", op: "truthy" }],
		unless: [],
		outcome: "dismiss",
	},
	{
		id: "pass-through-class",
		kind: "aposd.pass-through-class",
		when: [{ fact: "forwarders.length", op: "gte", value: 3 }],
		unless: [],
		outcome: "ask-jev",
	},
	{
		id: "pass-through-variable",
		kind: "aposd.pass-through-variable",
		when: [{ fact: "intermediates", op: "gte", value: 2 }],
		unless: [],
		outcome: "ask-jev",
	},
	{
		id: "co-change-without-import",
		kind: "aposd.co-change-without-import",
		when: [],
		unless: [],
		outcome: "ask-agent",
	},
	// Triage routes: a model is asked only about the ambiguous band; a strict flag stays advisory.
	{
		id: "shallow-module-triage",
		kind: "aposd.shallow-module",
		when: [{ fact: "triage", op: "eq", value: "needs-model" }],
		unless: [],
		outcome: "ask-jev",
	},
	{
		id: "shallow-module-flag",
		kind: "aposd.shallow-module",
		when: [{ fact: "triage", op: "eq", value: "flag" }],
		unless: [],
		outcome: "non-blocking",
	},
	{
		id: "exception-density-triage",
		kind: "aposd.exception-density",
		when: [{ fact: "triage", op: "eq", value: "needs-model" }],
		unless: [],
		outcome: "ask-jev",
	},
	{
		id: "exception-density-flag",
		kind: "aposd.exception-density",
		when: [{ fact: "triage", op: "eq", value: "flag" }],
		unless: [],
		outcome: "non-blocking",
	},
];

export const DEFAULT_RULES: readonly Rule[] = rules.map((rule) => ruleSchema.parse(rule));
