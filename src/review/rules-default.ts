/** The bundled rule table. Starting judgment, uncalibrated: only deterministic evidence may block. */
import { type Rule, ruleSchema } from "./rules.ts";

const rules: Rule[] = [
	{
		id: "clone-shared-rule",
		kind: "aposd.clone-co-change",
		when: [{ fact: "verdict", op: "eq", value: "shared-rule" }],
		unless: [],
		outcome: "blocking",
		cost: "{commitsTouchingTogether} of {commitsTouchingAny} commits changed every copy together; each change is made again in {files.length} files ({files})",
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
		outcome: "blocking",
		cost: "{forwarders.length} of {publicMethods} public methods only forward ({forwarders}), so each signature change is repeated in the wrapper",
	},
	{
		id: "pass-through-variable",
		kind: "aposd.pass-through-variable",
		when: [{ fact: "intermediates", op: "gte", value: 2 }],
		unless: [],
		outcome: "blocking",
		cost: "parameter {parameter} is threaded through {intermediates} functions that never read it, so adding or changing it touches every one",
	},
	{
		id: "co-change-without-import",
		kind: "aposd.co-change-without-import",
		when: [],
		unless: [],
		outcome: "ask-agent",
	},
	{
		id: "shallow-module-ranks",
		kind: "aposd.shallow-module",
		when: [],
		unless: [],
		outcome: "non-blocking",
	},
];

export const DEFAULT_RULES: readonly Rule[] = rules.map((rule) => ruleSchema.parse(rule));
