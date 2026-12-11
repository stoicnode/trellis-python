/**
 * `trellis review <report.json>`: deterministic APOSD review of a saved audit
 * report (SPEC §12). Thin per SPEC §13.1: parse flags, call the core
 * {@link runReview} service, shape output. Exit `2` when anything is blocking
 * (the report is still emitted), `1` on an operational error.
 */
import type { Command } from "commander";
import {
	type ReviewResult,
	type ReviewRunOptions,
	renderReviewMarkdown,
	renderReviewTerminal,
	runReview,
} from "../review/index.ts";
import { CliError, EXIT, emit, FailOnExit, type Rendered, resolveFormat } from "./output.ts";

interface ReviewCliOptions {
	json?: boolean;
	md?: boolean;
	config?: string;
	base?: string;
	root?: string;
	body?: string;
	ruff?: boolean;
	jev?: boolean;
	jevDryRun?: boolean;
	jevCache?: string;
	haiku?: boolean;
	haikuDryRun?: boolean;
}

export function registerReview(program: Command): void {
	program
		.command("review")
		.argument("<report.json>", "saved audit report with aposd findings")
		.description(
			"APOSD review of a saved report: rule decisions, gate and ledger (deterministic); optional --ruff, --jev, --haiku evidence",
		)
		.option("--config <file>", "trellis.yaml whose review.rules replace the bundled rule table")
		.option("--base <ref>", "Git ref to diff HEAD against; enables the gate and exemption ledger")
		.option("--root <dir>", "audited root for Git and module sizes (default: cwd)")
		.option("--body <file>", "PR body text searched for a '## Design note' heading")
		.option(
			"--ruff",
			"also run Ruff (naming, annotations, docstrings, commented-out code) as unscored evidence",
		)
		.option(
			"--jev",
			"send ask-jev packets (source excerpts) to Jev via OpenRouter; needs OPENROUTER_API_KEY",
		)
		.option("--jev-dry-run", "build the Jev packets and send nothing")
		.option("--jev-cache <dir>", "directory caching Jev answers by packet hash")
		.option(
			"--haiku",
			"send modules with findings to a flash-tier model (GLM) via OpenRouter for design review; needs OPENROUTER_API_KEY",
		)
		.option("--haiku-dry-run", "list the modules that would be sent and send nothing")
		.action(function (this: Command, reportPath: string) {
			return runReviewCommand(reportPath, this.optsWithGlobals() as ReviewCliOptions);
		});
}

function blockingLines(result: ReviewResult): string[] {
	return [
		...result.changeItems.map((item) => `blocking ${item.kind}: ${item.cost}`),
		...result.findings
			.filter((f) => f.outcome === "blocking")
			.map((f) => `blocking ${f.kind} at ${f.path}:${f.line}: ${f.cost ?? f.summary}`),
	];
}

function requestOf(opts: ReviewCliOptions): ReviewRunOptions {
	return {
		...(opts.config ? { configPath: opts.config } : {}),
		...(opts.base ? { base: opts.base } : {}),
		...(opts.root ? { root: opts.root } : {}),
		...(opts.body ? { bodyPath: opts.body } : {}),
		...(opts.ruff ? { ruff: true } : {}),
		...(opts.jev || opts.jevDryRun
			? {
					jev: {
						...(opts.jevDryRun ? { dryRun: true } : {}),
						...(opts.jevCache ? { cacheDir: opts.jevCache } : {}),
					},
				}
			: {}),
		...(opts.haiku || opts.haikuDryRun ? { haiku: opts.haikuDryRun ? { dryRun: true } : {} } : {}),
	};
}

async function runReviewCommand(reportPath: string, opts: ReviewCliOptions): Promise<void> {
	const format = resolveFormat(opts);
	let result: ReviewResult;
	try {
		result = await runReview(reportPath, requestOf(opts));
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw new CliError(error instanceof Error ? error.message : String(error), EXIT.ERROR);
	}
	emit(format, {
		human: renderReviewTerminal(result),
		json: result,
		md: renderReviewMarkdown(result),
	} satisfies Rendered);
	const reasons = blockingLines(result);
	if (reasons.length > 0) throw new FailOnExit(reasons);
}
