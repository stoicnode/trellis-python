#!/usr/bin/env bun
/**
 * APOSD detector self-check on injected, known-positive violations.
 *
 * Research only: copies small packages to temp dirs, injects one violation per kind,
 * checks the package's own tests still pass (and that they can fail at all: canary), then asks
 * the real detectors whether they flag the injected unit. Nothing here feeds `trellis audit` or
 * scoring. The injected shapes sit at the detector thresholds by construction, so the headline
 * "self-check pass rate" is a regression guard, NOT recall, and must never be used for precision
 * or thresholds.
 *
 * usage: aposd-injection-recall.ts --fixtures <dir of packages with tests/> [--prepared-root <dir>
 *   [--test-command "<cmd>"]] [--seed <text>] [--repeats N] [--kinds k,k] [--json <out.json>]
 * Pinned repositories are only ever copied; their tests run only when --test-command is passed.
 * Exit status is non-zero on any missed, invalid or baseline-failed trial, or when nothing counted.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discoverSourceInventory } from "../src/discovery/index.ts";
import { wilson } from "../src/research/gold-metrics.ts";
import { aposdFindingsIn, flagsInjection } from "../src/research/injection-detect.ts";
import { copyPackage, testsPass, writableTarget } from "../src/research/injection-sandbox.ts";
import {
	compareText,
	INJECTION_KINDS,
	INJECTORS,
	type InjectionKind,
} from "../src/research/violation-injectors.ts";

export type TestPolicy = { command: string } | { command: null };

export type TrialStatus = "detected" | "missed" | "invalid" | "no-site" | "baseline-failed";

export interface Trial {
	pkg: string;
	kind: InjectionKind;
	repeat: number;
	status: TrialStatus;
	/** Whether the package tests ran before and after (false: not run by policy). */
	testsRun: boolean;
	/** Tests ran AND a canary failure in the target file made them fail (they can see the file). */
	verified?: boolean;
	file?: string;
	line?: number;
	/** sha256 of the injected source, to tell identical injection sites apart. */
	hash?: string;
}

export interface RecallRow {
	kind: InjectionKind;
	/** Raw counted trials (detected or missed), including repeats of the same site. */
	trials: number;
	/** Distinct counted sites: (kind, file, line, injected source). The unit of every figure below. */
	injected: number;
	/** Distinct sites whose injection broke the package tests. */
	invalid: number;
	unverified: number;
	detected: number;
	/** detected / injected distinct sites: a self-check pass rate, not recall. */
	recall: number | null;
	low: number;
	high: number;
}

const DEFAULT_TEST_COMMAND = "python3 -B -m unittest discover";

function hashOrder(items: readonly string[], seed: string, kind: string): string[] {
	const key = (s: string) =>
		new Bun.CryptoHasher("sha256").update(`${seed}\0${kind}\0${s}`).digest("hex");
	return [...items].sort((a, b) => compareText(key(a), key(b)) || compareText(a, b));
}

async function productionPython(root: string): Promise<string[]> {
	const inventory = await discoverSourceInventory(root);
	return inventory.files
		.filter((f) => f.language === "python" && f.sourceSet === "production")
		.map((f) => f.path);
}

/** Whether the tests fail when `file` raises at import: false means they cannot see this file. */
async function canarySensitive(source: string, file: string, command: string): Promise<boolean> {
	const scratch = await mkdtemp(join(tmpdir(), "trellis-injection-canary-"));
	try {
		await copyPackage(source, scratch);
		const target = await writableTarget(scratch, file);
		if (target === null) return false;
		await writeFile(target, `${await readFile(target, "utf8")}\nraise RuntimeError("canary")\n`);
		return !(await testsPass(scratch, command));
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

/** Post-injection test verdict: failed, passed-but-blind (canary passes), verified, or not run. */
async function verifyTests(
	root: string,
	source: string,
	file: string,
	command: string | null,
	canaries: Map<string, Promise<boolean>>,
): Promise<"failed" | "unverified" | "verified"> {
	if (command === null) return "unverified";
	if (!(await testsPass(root, command))) return "failed";
	const cached = canaries.get(file) ?? canarySensitive(source, file, command);
	canaries.set(file, cached);
	return (await cached) ? "verified" : "unverified";
}

/** One trial: inject into a fresh copy of `source`, re-run its tests, run the detectors. */
async function trial(
	pkg: string,
	source: string,
	kind: InjectionKind,
	repeat: number,
	seed: string,
	command: string | null,
	canaries: Map<string, Promise<boolean>>,
): Promise<Trial> {
	const base = { pkg, kind, repeat, testsRun: command !== null };
	const root = await mkdtemp(join(tmpdir(), "trellis-injection-"));
	try {
		await copyPackage(source, root);
		const before = await aposdFindingsIn(root);
		const runSeed = `${seed}:${repeat}`;
		for (const file of hashOrder(await productionPython(root), runSeed, kind)) {
			if ((await writableTarget(root, file)) === null) continue;
			const original = await readFile(join(root, file), "utf8");
			const injection = INJECTORS[kind](original, runSeed);
			if (injection === null) continue;
			const target = await writableTarget(root, file);
			if (target === null) continue;
			await writeFile(target, injection.source);
			const site = {
				file,
				line: injection.line,
				hash: createHash("sha256").update(injection.source).digest("hex"),
			};
			const verdict = await verifyTests(root, source, file, command, canaries);
			if (verdict === "failed") return { ...base, ...site, status: "invalid" };
			const verified = verdict === "verified";
			const flagged = flagsInjection(await aposdFindingsIn(root), file, injection, before);
			return { ...base, ...site, verified, status: flagged ? "detected" : "missed" };
		}
		return { ...base, status: "no-site" };
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

/** Baseline-check one package, then run every kind `repeats` times against it. */
export async function measurePackage(
	pkg: string,
	source: string,
	options: { seed: string; repeats: number; kinds: readonly InjectionKind[]; policy: TestPolicy },
): Promise<Trial[]> {
	const command = options.policy.command;
	if (command !== null) {
		const copy = await mkdtemp(join(tmpdir(), "trellis-injection-base-"));
		try {
			await copyPackage(source, copy);
			if (!(await testsPass(copy, command)))
				return options.kinds.map((kind) => ({
					pkg,
					kind,
					repeat: 0,
					status: "baseline-failed" as const,
					testsRun: true,
				}));
		} finally {
			await rm(copy, { recursive: true, force: true });
		}
	}
	const out: Trial[] = [];
	const canaries = new Map<string, Promise<boolean>>();
	for (const kind of options.kinds)
		for (let repeat = 0; repeat < options.repeats; repeat++)
			out.push(await trial(pkg, source, kind, repeat, options.seed, command, canaries));
	return out;
}

/** One entry per distinct (kind, file, line, injected source); repeats of a site collapse. */
function distinctSites(trials: readonly Trial[]): Trial[] {
	const seen = new Map<string, Trial>();
	for (const t of trials) {
		const key = [t.pkg, t.kind, t.file, t.line, t.hash ?? `repeat-${t.repeat}`].join("\0");
		if (!seen.has(key)) seen.set(key, t);
	}
	return [...seen.values()];
}

/**
 * Per-kind self-check pass rate over DISTINCT injection sites: detected over injected-and-valid
 * (invalid injections are not counted). Repeats landing on the same site count once, so the
 * Wilson interval is not inflated by pseudo-replication.
 */
export function summarize(trials: readonly Trial[], kinds: readonly InjectionKind[]): RecallRow[] {
	return kinds.map((kind) => {
		const mine = trials.filter((t) => t.kind === kind);
		const sites = distinctSites(mine);
		const counted = sites.filter((t) => t.status === "detected" || t.status === "missed");
		const detected = counted.filter((t) => t.status === "detected").length;
		const interval = wilson(detected, counted.length);
		return {
			kind,
			trials: mine.filter((t) => t.status === "detected" || t.status === "missed").length,
			injected: counted.length,
			invalid: sites.filter((t) => t.status === "invalid").length,
			unverified: counted.filter((t) => !t.testsRun || t.verified !== true).length,
			detected,
			recall: counted.length === 0 ? null : detected / counted.length,
			low: interval.low,
			high: interval.high,
		};
	});
}

/** Non-zero when any trial missed, was invalid or failed its baseline, or nothing was counted. */
export function exitCodeFor(trials: readonly Trial[]): number {
	const counted = trials.filter((t) => t.status === "detected" || t.status === "missed").length;
	const bad = trials.some(
		(t) => t.status === "missed" || t.status === "invalid" || t.status === "baseline-failed",
	);
	return bad || counted === 0 ? 1 : 0;
}

export function formatTable(rows: readonly RecallRow[]): string {
	const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
	const header =
		"kind                         trials  sites  invalid  detected  self-check pass rate  95% Wilson (sites)";
	const lines = rows.map(
		(r) =>
			`${r.kind.padEnd(28)} ${String(r.trials).padStart(7)}  ${String(r.injected).padStart(5)}  ${String(r.invalid).padStart(7)}  ${String(r.detected).padStart(8)}  ${(r.recall === null ? "n/a" : pct(r.recall)).padStart(20)}  ${r.recall === null ? "n/a" : `[${pct(r.low)}, ${pct(r.high)}]`}`,
	);
	const sites = rows.reduce((n, r) => n + r.injected, 0);
	const detected = rows.reduce((n, r) => n + r.detected, 0);
	const invalid = rows.reduce((n, r) => n + r.invalid, 0);
	const unverified = rows.reduce((n, r) => n + r.unverified, 0);
	const headline = `self-check pass rate (by construction at thresholds, not recall): ${detected} of ${sites} distinct sites detected, ${invalid} invalid`;
	const note =
		unverified > 0
			? [
					`${unverified} counted site(s) are unverified: tests NOT run (no --test-command) or the canary did not fail them.`,
				]
			: [];
	return [headline, header, ...lines, ...note].join("\n");
}

function option(args: string[], name: string): string | undefined {
	const i = args.indexOf(name);
	return i < 0 ? undefined : args[i + 1];
}

async function packageDirs(root: string): Promise<string[]> {
	const entries = await readdir(root, { withFileTypes: true });
	return entries
		.filter((e) => e.isDirectory() && !e.name.startsWith("."))
		.map((e) => join(root, e.name))
		.sort();
}

async function preparedScopes(prepared: string): Promise<Array<{ id: string; dir: string }>> {
	const manifest = JSON.parse(
		await readFile(resolve(import.meta.dir, "../corpus/python-calibration/manifest.json"), "utf8"),
	) as { repositories: Array<{ id: string; scopes: Array<{ path: string }> }> };
	return manifest.repositories.flatMap((r) =>
		r.scopes.map((s) => ({ id: `${r.id}:${s.path}`, dir: resolve(prepared, r.id, s.path) })),
	);
}

class UsageError extends Error {}

function parseOptions(args: string[]): {
	seed: string;
	repeats: number;
	kinds: InjectionKind[];
	explicit: string | undefined;
} {
	const repeatsText = option(args, "--repeats") ?? "1";
	if (!/^[1-9]\d*$/.test(repeatsText))
		throw new UsageError(`--repeats must be a positive integer, got "${repeatsText}"`);
	const only = option(args, "--kinds")?.split(",");
	const unknown = (only ?? []).filter((k) => !(INJECTION_KINDS as readonly string[]).includes(k));
	if (unknown.length > 0)
		throw new UsageError(
			`unknown --kinds: ${unknown.join(", ")} (known: ${INJECTION_KINDS.join(", ")})`,
		);
	const explicit = option(args, "--test-command");
	if (args.includes("--test-command") && (explicit === undefined || explicit.trim() === ""))
		throw new UsageError("--test-command must not be empty");
	return {
		seed: option(args, "--seed") ?? "trellis-injection-1",
		repeats: Number(repeatsText),
		kinds: INJECTION_KINDS.filter((k) => only === undefined || only.includes(k)),
		explicit,
	};
}

async function main(): Promise<number> {
	const args = process.argv.slice(2);
	const fixtures = option(args, "--fixtures");
	const prepared = option(args, "--prepared-root");
	if (fixtures === undefined && prepared === undefined)
		throw new UsageError("need --fixtures or --prepared-root");
	const { seed, repeats, kinds, explicit } = parseOptions(args);
	const trials: Trial[] = [];
	for (const dir of fixtures === undefined ? [] : await packageDirs(resolve(fixtures))) {
		const policy = { command: explicit ?? DEFAULT_TEST_COMMAND };
		trials.push(
			...(await measurePackage(dir.split("/").at(-1) ?? dir, dir, {
				seed,
				repeats,
				kinds,
				policy,
			})),
		);
	}
	for (const scope of prepared === undefined ? [] : await preparedScopes(resolve(prepared))) {
		// Pinned repositories: project code runs only when the user supplied the command.
		const policy = { command: explicit ?? null };
		trials.push(...(await measurePackage(scope.id, scope.dir, { seed, repeats, kinds, policy })));
	}
	const rows = summarize(trials, kinds);
	console.log(formatTable(rows));
	for (const t of trials.filter((t) => t.status !== "detected"))
		console.error(
			`  ${t.status}: ${t.pkg} ${t.kind}${t.file === undefined ? "" : ` ${t.file}:${t.line}`}`,
		);
	const json = option(args, "--json");
	if (json !== undefined)
		await writeFile(json, `${JSON.stringify({ seed, rows, trials }, null, "\t")}\n`);
	return exitCodeFor(trials);
}

if (import.meta.main) {
	try {
		process.exitCode = await main();
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		console.error(error.message);
		process.exitCode = 1;
	}
}
