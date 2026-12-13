/**
 * `trellis review <report.json>`: deterministic APOSD review of a saved audit
 * report (SPEC §12). Thin per SPEC §13.1: parse flags, call the core
 * {@link runReview} service, shape output. Exit `2` when anything is blocking
 * (the report is still emitted), `1` on an operational error.
 */
import { type Command, Option } from "commander";
import {
	type HaikuProvider,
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
	haikuCache?: string;
	haikuProvider?: string;
	designReviewCache?: string;
	designReviewProvider?: string;
	designReviewTimeBudget?: string;
	decisions?: boolean;
	decisionsDryRun?: boolean;
	decisionsCache?: string;
	designReview?: boolean;
	designReviewDryRun?: boolean;
	designReviewUnflagged?: boolean;
	allowProviderDataCollection?: boolean;
}

export function registerReview(program: Command): void {
	program
		.command("review")
		.argument("<report.json>", "saved audit report with aposd findings")
		.description(
			"APOSD review of a saved report: rule decisions, gate and ledger (deterministic); optional --ruff, --decisions, --design-review evidence",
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
			"--decisions",
			"send ask-jev packets (source excerpts) to a Liquid AI decision model via OpenRouter; needs OPENROUTER_API_KEY (alias: --jev)",
		)
		.option(
			"--decisions-dry-run",
			"build the decision packets and send nothing (alias: --jev-dry-run)",
		)
		.option(
			"--decisions-cache <dir>",
			"directory caching answers by packet hash (alias: --jev-cache)",
		)
		.option(
			"--design-review",
			"send modules with findings to a flash-tier model (GLM) via OpenRouter; needs OPENROUTER_API_KEY (alias: --haiku)",
		)
		.option(
			"--design-review-dry-run",
			"list the modules that would be sent and send nothing (alias: --haiku-dry-run)",
		)
		.option(
			"--design-review-unflagged",
			"also send the largest modules that have no finding to the design review (sends more source)",
		)
		.option(
			"--design-review-cache <dir>",
			"directory caching verified design-review results by request hash (alias: --haiku-cache)",
		)
		.option(
			"--design-review-provider <name>",
			"openrouter (default) or claude-cli (your Claude Code login: source goes to Anthropic, no API key) (alias: --haiku-provider)",
		)
		.option(
			"--design-review-time-budget <minutes>",
			"claude-cli only: stop sending after this many minutes (default 20); the rest is listed as skipped",
		)
		.option(
			"--allow-provider-data-collection",
			"let OpenRouter route to providers that may retain or train on prompts (default: denied)",
		)
		.addOption(new Option("--jev").hideHelp())
		.addOption(new Option("--jev-dry-run").hideHelp())
		.addOption(new Option("--jev-cache <dir>").hideHelp())
		.addOption(new Option("--haiku").hideHelp())
		.addOption(new Option("--haiku-dry-run").hideHelp())
		.addOption(new Option("--haiku-cache <dir>").hideHelp())
		.addOption(new Option("--haiku-provider <name>").hideHelp())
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

function jevOptions(opts: ReviewCliOptions): ReviewRunOptions["jev"] {
	const dryRun = opts.decisionsDryRun || opts.jevDryRun;
	if (!(opts.decisions || opts.jev || dryRun)) return undefined;
	const cacheDir = opts.decisionsCache ?? opts.jevCache;
	return {
		...(opts.allowProviderDataCollection ? { allowDataCollection: true } : {}),
		...(dryRun ? { dryRun: true } : {}),
		...(cacheDir ? { cacheDir } : {}),
	};
}

/** The provider flag exactly as the user typed it, for error text. */
function providerFlag(opts: ReviewCliOptions): string {
	return opts.designReviewProvider === undefined ? "--haiku-provider" : "--design-review-provider";
}

/** The provider, validated whether or not the stage is enabled (a typo must not pass silently). */
function haikuProvider(opts: ReviewCliOptions): HaikuProvider | undefined {
	const provider = opts.designReviewProvider ?? opts.haikuProvider;
	if (provider === undefined) return undefined;
	if (provider !== "openrouter" && provider !== "claude-cli")
		throw new CliError(
			`${providerFlag(opts)} must be openrouter or claude-cli, not ${provider}`,
			EXIT.ERROR,
		);
	if (provider === "claude-cli" && opts.allowProviderDataCollection)
		throw new CliError(
			`--allow-provider-data-collection is an OpenRouter setting and does not apply to ${providerFlag(opts)} claude-cli; drop one of them`,
			EXIT.ERROR,
		);
	return provider;
}

function timeBudgetMs(opts: ReviewCliOptions): number | undefined {
	if (opts.designReviewTimeBudget === undefined) return undefined;
	const minutes = Number(opts.designReviewTimeBudget);
	if (!Number.isFinite(minutes) || minutes <= 0)
		throw new CliError(
			`--design-review-time-budget must be a positive number of minutes, not ${opts.designReviewTimeBudget}`,
			EXIT.ERROR,
		);
	return Math.round(minutes * 60_000);
}

function haikuOptions(opts: ReviewCliOptions): ReviewRunOptions["haiku"] {
	const provider = haikuProvider(opts);
	const budget = timeBudgetMs(opts);
	const dryRun = opts.designReviewDryRun || opts.haikuDryRun;
	if (!(opts.designReview || opts.haiku || dryRun)) return undefined;
	const cacheDir = opts.designReviewCache ?? opts.haikuCache;
	return {
		...(provider === undefined ? {} : { provider }),
		...(budget === undefined ? {} : { timeBudgetMs: budget }),
		...(cacheDir ? { cacheDir } : {}),
		...(opts.allowProviderDataCollection ? { allowDataCollection: true } : {}),
		...(dryRun ? { dryRun: true } : {}),
		...(opts.designReviewUnflagged ? { unflagged: true } : {}),
	};
}

export function stageOptions(opts: ReviewCliOptions): Pick<ReviewRunOptions, "jev" | "haiku"> {
	const jev = jevOptions(opts);
	const haiku = haikuOptions(opts);
	return { ...(jev ? { jev } : {}), ...(haiku ? { haiku } : {}) };
}

function requestOf(opts: ReviewCliOptions): ReviewRunOptions {
	return {
		...(opts.config ? { configPath: opts.config } : {}),
		...(opts.base ? { base: opts.base } : {}),
		...(opts.root ? { root: opts.root } : {}),
		...(opts.body ? { bodyPath: opts.body } : {}),
		...(opts.ruff ? { ruff: true } : {}),
		...stageOptions(opts),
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
