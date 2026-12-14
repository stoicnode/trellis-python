/**
 * Quality-budget inspection (SPEC §5.5, trellis-a97d): coverage, file-size,
 * and duplication budgets plus the checks that enforce them.
 *
 * Supported budget formats (declarative only):
 *
 * - **coverage** — a JSON budget file (`scripts/coverage-budgets.json` or
 *   `coverage-budgets.json`);
 * - **file-size** — a JSON budget file (`scripts/file-size-budgets.json` or
 *   `file-size-budgets.json`);
 * - **duplication** — a `.jscpd.json` config or a declarative `jscpd` key in
 *   the root manifest.
 *
 * Evidence rules:
 *
 * - a parseable budget surface exists → `configured`;
 * - additionally, an enforcing check reference exists — a manifest script or
 *   CI `run:` command naming the budget file (or invoking `jscpd`, which reads
 *   `.jscpd.json` by convention) — and that reference is CI-reachable →
 *   `structurally-wired`;
 * - for coverage and file-size budgets, one hop is followed from a
 *   CI-reachable command to the local script file it runs
 *   (`ci → package script → scripts/check-*.ts`); a literal reference to the
 *   budget path or basename in that file's source is enforcement
 *   (trellis-b412). Files are read as text only, never imported or executed;
 *   a script file that is not CI-reachable proves nothing;
 * - an unparseable budget file, or coverage thresholds living only in an
 *   executable test-runner config (`vitest.config.ts`, `jest.config.js`), →
 *   `unknown`: executable configuration is never imported or guessed;
 * - script bodies referencing **missing** local files (check scripts, budget
 *   JSON) produce located broken-reference findings (shared pass over every
 *   manifest script).
 */
import type { Finding } from "../contract/index.ts";
import { extractLocalPaths } from "./shell.ts";
import type { SafeguardContext, SurfaceEvidence } from "./types.ts";
import { brokenPathFindings, ciReachableScripts, describeReach, type Reach } from "./wiring.ts";

/** One budget kind's file surfaces and how its enforcing check is recognized. */
interface BudgetSpec {
	/** Candidate budget files, checked in order. */
	files: readonly string[];
	/**
	 * True when a script/CI command body enforces the budget: it names the
	 * budget file, or (duplication only) invokes the tool that reads the
	 * config by convention.
	 */
	enforcedBy: (body: string, budgetPath: string) => boolean;
	/**
	 * True when one hop into a CI-reachable local script file counts: the file's
	 * source naming the budget path (or its basename) is enforcement evidence
	 * (trellis-b412). The file is read as text only, never imported or run.
	 */
	followScriptFiles: boolean;
}

const BUDGET_SPECS: Record<string, BudgetSpec> = {
	"coverage-budget": {
		files: ["scripts/coverage-budgets.json", "coverage-budgets.json"],
		enforcedBy: (body, budgetPath) => body.includes(budgetPath),
		followScriptFiles: true,
	},
	"file-size-budget": {
		files: ["scripts/file-size-budgets.json", "file-size-budgets.json"],
		enforcedBy: (body, budgetPath) => body.includes(budgetPath),
		followScriptFiles: true,
	},
	"duplication-budget": {
		files: [".jscpd.json"],
		enforcedBy: (body) => /\bjscpd\b/.test(body),
		followScriptFiles: false,
	},
};

/** Executable configs that may hold coverage thresholds — unsupported surfaces. */
const EXECUTABLE_COVERAGE_CONFIGS = [
	"vitest.config.ts",
	"vitest.config.js",
	"jest.config.ts",
	"jest.config.js",
];

/** Script-file extensions whose source may name a budget (read as text only). */
const SCRIPT_FILE_RE = /\.(?:[cm]?[jt]s|tsx|jsx|sh|bash|py)$/;

/**
 * One hop from a CI-reachable command body to a local script file it runs: a
 * literal reference to the budget path or its basename in that file's source
 * is enforcement. Returns the evidence note or `null`.
 */
async function scriptFileNamesBudget(
	ctx: SafeguardContext,
	body: string,
	budgetPath: string,
	origin: string,
): Promise<string | null> {
	const basename = budgetPath.slice(budgetPath.lastIndexOf("/") + 1);
	for (const rel of extractLocalPaths(body)) {
		if (rel === budgetPath || !SCRIPT_FILE_RE.test(rel)) continue;
		const source = await ctx.readText(rel);
		if (source === null) continue;
		if (source.includes(budgetPath) || source.includes(basename)) {
			return `${origin} → ${rel} → ${budgetPath}`;
		}
	}
	return null;
}

/** One-hop search: CI commands, then CI-reachable scripts, running a file that names the budget. */
async function budgetNamedInScriptFile(
	ctx: SafeguardContext,
	budgetPath: string,
	reachable: ReadonlyMap<string, Reach>,
): Promise<string | null> {
	for (const workflow of ctx.workflows) {
		for (const command of workflow.commands) {
			const hit = await scriptFileNamesBudget(ctx, command.text, budgetPath, workflow.path);
			if (hit !== null) return hit;
		}
	}
	for (const script of ctx.manifest?.scripts ?? []) {
		const via = reachable.get(script.name);
		if (via === undefined) continue;
		const origin = describeReach(script.name, via);
		const hit = await scriptFileNamesBudget(ctx, script.body, budgetPath, origin);
		if (hit !== null) return hit;
	}
	return null;
}

/**
 * The evidence note when a CI-reachable command or script enforces the
 * budget: by naming it, or (when the spec allows) through one hop into a
 * local script file that names it. `null` when no CI-reachable evidence exists.
 */
async function budgetEnforced(
	ctx: SafeguardContext,
	spec: BudgetSpec,
	budgetPath: string,
): Promise<string | null> {
	const scripts = ctx.manifest?.scripts ?? [];
	const ciDirect = ctx.workflows.some((w) =>
		w.commands.some((c) => spec.enforcedBy(c.text, budgetPath)),
	);
	if (ciDirect) return "a CI workflow invokes the enforcing check";
	// ciReachableScripts computes the full run-reference closure, so a hit here
	// covers direct and transitive wiring alike.
	const reachable = ciReachableScripts(ctx);
	const direct = scripts.find((s) => reachable.has(s.name) && spec.enforcedBy(s.body, budgetPath));
	if (direct !== undefined) {
		const via = reachable.get(direct.name);
		if (via !== undefined) return `script '${direct.name}' is reachable from ${via.workflow}`;
	}
	return spec.followScriptFiles ? await budgetNamedInScriptFile(ctx, budgetPath, reachable) : null;
}

/** Inspect one budget kind. */
async function inspectBudget(ctx: SafeguardContext, spec: BudgetSpec): Promise<SurfaceEvidence> {
	for (const rel of spec.files) {
		const text = await ctx.readText(rel);
		if (text === null) continue;
		try {
			JSON.parse(text);
		} catch {
			return {
				level: "unknown",
				locations: [{ path: rel }],
				notes: [`${rel} is not parseable JSON; the budget is unverified`],
				findings: [],
			};
		}
		const enforced = await budgetEnforced(ctx, spec, rel);
		return {
			level: enforced !== null ? "structurally-wired" : "configured",
			locations: [{ path: rel }],
			notes: [
				enforced !== null
					? `enforcing check referenced: ${enforced}`
					: "no CI-reachable check references the budget",
			],
			findings: [],
		};
	}
	return { level: "absent", locations: [], notes: [], findings: [] };
}

/** The declarative `jscpd` manifest key is a budget surface too. */
async function inspectDuplication(ctx: SafeguardContext): Promise<SurfaceEvidence> {
	const file = await inspectBudget(ctx, BUDGET_SPECS["duplication-budget"] as BudgetSpec);
	if (file.level !== "absent") return file;
	if (ctx.manifest?.jscpdConfig === true) {
		const enforced = await budgetEnforced(
			ctx,
			BUDGET_SPECS["duplication-budget"] as BudgetSpec,
			"package.json",
		);
		return {
			level: enforced !== null ? "structurally-wired" : "configured",
			locations: [{ path: "package.json" }],
			notes: [
				enforced !== null
					? `enforcing check referenced: ${enforced}`
					: "no CI-reachable check invokes jscpd",
			],
			findings: [],
		};
	}
	return file;
}

/** Executable coverage configs downgrade an absent JSON surface to `unknown`. */
async function inspectCoverage(ctx: SafeguardContext): Promise<SurfaceEvidence> {
	const json = await inspectBudget(ctx, BUDGET_SPECS["coverage-budget"] as BudgetSpec);
	if (json.level !== "absent") return json;
	for (const rel of EXECUTABLE_COVERAGE_CONFIGS) {
		if (await ctx.fileExists(rel)) {
			return {
				level: "unknown",
				locations: [{ path: rel }],
				notes: [`${rel} is executable configuration; any coverage thresholds in it are unverified`],
				findings: [],
			};
		}
	}
	return json;
}

/**
 * Shared broken-reference pass over every manifest script: a script body
 * naming a repo-local file that does not exist is a broken check reference,
 * located at the script's package.json line.
 */
export async function findBrokenScriptReferences(ctx: SafeguardContext): Promise<Finding[]> {
	const findings: Finding[] = [];
	for (const script of ctx.manifest?.scripts ?? []) {
		const localPaths = extractLocalPaths(script.body);
		findings.push(
			...(await brokenPathFindings(
				ctx,
				{ path: ctx.manifest?.path ?? "package.json", line: script.line },
				script.body,
				`script '${script.name}'`,
				localPaths,
			)),
		);
	}
	return findings;
}

/** Inspect all budget kinds; ids map to their evidence. */
export async function inspectBudgets(ctx: SafeguardContext): Promise<Map<string, SurfaceEvidence>> {
	const results = new Map<string, SurfaceEvidence>();
	results.set("coverage-budget", await inspectCoverage(ctx));
	results.set(
		"file-size-budget",
		await inspectBudget(ctx, BUDGET_SPECS["file-size-budget"] as BudgetSpec),
	);
	results.set("duplication-budget", await inspectDuplication(ctx));
	return results;
}
