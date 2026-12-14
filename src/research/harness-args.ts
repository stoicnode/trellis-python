/** Argument parsing and the injectable environment of the model-harness CLIs (research only). */
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import type { ProcessRunner } from "./harness-jurors.ts";
import { DEFAULT_MIN_DELTA } from "./model-harness-metrics.ts";

export interface HarnessEnv {
	/** Repository root that default corpus paths resolve against. */
	root: string;
	env: Readonly<Record<string, string | undefined>>;
	out: (text: string) => void;
	log: (text: string) => void;
	fetch?: typeof fetch;
	runProcess?: ProcessRunner;
	/** Backoff sleep for the CLI juror's retries; tests pass a no-op. */
	sleep?: (ms: number) => Promise<void>;
}

export function defaultEnv(): HarnessEnv {
	return {
		root: new URL("../..", import.meta.url).pathname,
		env: process.env,
		out: (text) => process.stdout.write(text),
		log: (text) => console.error(text),
	};
}

export interface FlagSpec {
	values: readonly string[];
	bools: readonly string[];
}

/** Raw `--name value` and `--name` pairs; an unknown flag, a stray token or a missing value throws. */
export function parseFlags(
	args: readonly string[],
	spec: FlagSpec,
): { values: Map<string, string>; bools: Set<string> } {
	const values = new Map<string, string>();
	const bools = new Set<string>();
	for (let at = 0; at < args.length; at += 1) {
		const name = args[at] ?? "";
		if (spec.bools.includes(name)) bools.add(name);
		else if (spec.values.includes(name)) {
			const value = args[at + 1];
			if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
			values.set(name, value);
			at += 1;
		} else throw new Error(`unknown argument ${name}`);
	}
	return { values, bools };
}

const SPEC: FlagSpec = {
	values: [
		"--source",
		"--corpus",
		"--fixtures",
		"--seeds",
		"--labels",
		"--key",
		"--prepared-root",
		"--manifest",
		"--routed",
		"--contrasts",
		"--latest-root",
		"--fixes-root",
		"--juror",
		"--model",
		"--arm",
		"--preamble",
		"--runs",
		"--max-usd",
		"--price-in",
		"--price-out",
		"--record",
		"--json",
		"--replay",
		"--min-delta",
		"--max-consecutive",
	],
	bools: ["--dry-run", "--show-packets", "--include-holdout", "--resume", "--allow-in-repo"],
};

/** A finite number above zero, from the text of a command-line value. */
const positive = (name: string) =>
	z.coerce
		.number({ error: `${name} must be a finite positive number` })
		.refine((n) => Number.isFinite(n) && n > 0, `${name} must be a finite positive number`);

const SOURCES = ["devised", "injected", "real", "routed-real", "real-contrast"] as const;

const argsSchema = z.object({
	source: z.array(z.enum(SOURCES)),
	corpus: z.string().optional(),
	fixtures: z.string().optional(),
	seeds: z.array(z.string().min(1)),
	labels: z.string().optional(),
	key: z.string().optional(),
	preparedRoot: z.string().optional(),
	manifest: z.string().optional(),
	routed: z.string().optional(),
	contrasts: z.string().optional(),
	latestRoot: z.string().optional(),
	fixesRoot: z.string().optional(),
	juror: z.enum(["jev", "claude-cli"]),
	model: z.string().min(1),
	arm: z.enum(["triage", "force-all"]),
	preamble: z.enum(["on", "off"]),
	runs: positive("--runs").pipe(z.number().int("--runs must be a positive integer")),
	maxUsd: positive("--max-usd"),
	priceIn: positive("--price-in"),
	priceOut: positive("--price-out"),
	minDelta: z.coerce
		.number()
		.refine((n) => Number.isFinite(n) && n >= 0, "--min-delta must be >= 0"),
	maxConsecutive: positive("--max-consecutive").pipe(z.number().int()),
	record: z.string().optional(),
	json: z.string().optional(),
	replay: z.array(z.string().min(1)).optional(),
	dryRun: z.boolean(),
	showPackets: z.boolean(),
	includeHoldout: z.boolean(),
	resume: z.boolean(),
	allowInRepo: z.boolean(),
});
export type HarnessArgs = z.infer<typeof argsSchema>;

const DEFAULTS: Record<string, string> = {
	"--source": "devised,injected",
	"--seeds": "h1",
	"--juror": "jev",
	"--model": "haiku",
	"--arm": "triage",
	"--preamble": "on",
	"--runs": "5",
	"--max-usd": "2",
	"--price-in": "1",
	"--price-out": "4",
	"--min-delta": String(DEFAULT_MIN_DELTA),
	"--max-consecutive": "5",
};

/** Validate the command line; throws a one-line error naming the first bad flag. */
export function parseArgs(args: readonly string[]): HarnessArgs {
	const { values, bools } = parseFlags(args, SPEC);
	const raw = (name: string): string | undefined => values.get(name) ?? DEFAULTS[name];
	const list = (name: string): string[] | undefined => raw(name)?.split(",");
	const parsed = argsSchema.safeParse({
		source: list("--source"),
		corpus: raw("--corpus"),
		fixtures: raw("--fixtures"),
		seeds: list("--seeds"),
		labels: raw("--labels"),
		key: raw("--key"),
		preparedRoot: raw("--prepared-root"),
		manifest: raw("--manifest"),
		routed: raw("--routed"),
		contrasts: raw("--contrasts"),
		latestRoot: raw("--latest-root"),
		fixesRoot: raw("--fixes-root"),
		juror: raw("--juror"),
		model: raw("--model"),
		arm: raw("--arm"),
		preamble: raw("--preamble"),
		runs: raw("--runs"),
		maxUsd: raw("--max-usd"),
		priceIn: raw("--price-in"),
		priceOut: raw("--price-out"),
		minDelta: raw("--min-delta"),
		maxConsecutive: raw("--max-consecutive"),
		record: raw("--record"),
		json: raw("--json"),
		replay: list("--replay"),
		dryRun: bools.has("--dry-run"),
		showPackets: bools.has("--show-packets"),
		includeHoldout: bools.has("--include-holdout"),
		resume: bools.has("--resume"),
		allowInRepo: bools.has("--allow-in-repo"),
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const path = issue?.path[0];
		throw new Error(
			`invalid ${typeof path === "string" ? path : "argument"}: ${issue?.message ?? ""}`,
		);
	}
	return parsed.data;
}

/**
 * Record and metric files hold packet-derived data and labels: they go outside the git work tree
 * (the repository at `root`, or any directory under a `.git`) unless `allow` is set.
 */
export function assertOutsideRepo(path: string, root: string, allow: boolean): void {
	if (allow) return;
	const full = resolve(path);
	const inside = relative(resolve(root), full);
	let dir = dirname(full);
	let tracked = !inside.startsWith("..");
	while (!tracked && dirname(dir) !== dir) {
		tracked = existsSync(join(dir, ".git"));
		dir = dirname(dir);
	}
	if (tracked)
		throw new Error(
			`${path} is inside a git work tree: write outside the repo or pass --allow-in-repo`,
		);
}
