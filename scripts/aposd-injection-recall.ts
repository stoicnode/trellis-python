#!/usr/bin/env bun
/**
 * APOSD detector recall on injected, known-positive violations.
 *
 * Research only: copies small packages to temp dirs, injects one violation per kind,
 * checks the package's own tests still pass, then asks the real detectors whether they flag
 * the injected unit. Nothing here feeds `trellis audit` or scoring. Synthetic positives must
 * never be used for precision or for thresholds: recall here is an upper bound.
 *
 * usage: aposd-injection-recall.ts --fixtures <dir of packages with tests/> [--prepared-root <dir>
 *   [--test-command "<cmd>"]] [--seed <text>] [--repeats N] [--kinds k,k] [--json <out.json>]
 * Pinned repositories are only ever copied; their tests run only when --test-command is passed.
 */
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discoverSourceInventory } from "../src/discovery/index.ts";
import { wilson } from "../src/research/gold-metrics.ts";
import { aposdFindingsIn, flagsInjection } from "../src/research/injection-detect.ts";
import {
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
	file?: string;
	line?: number;
}

export interface RecallRow {
	kind: InjectionKind;
	injected: number;
	invalid: number;
	unverified: number;
	detected: number;
	recall: number | null;
	low: number;
	high: number;
}

const DEFAULT_TEST_COMMAND = "python3 -B -m unittest discover";
const TEST_TIMEOUT_MS = 120_000;

/** Run a test command in `cwd`; true when it exits 0. */
export function testsPass(cwd: string, command: string): boolean {
	const run = spawnSync("sh", ["-c", command], {
		cwd,
		timeout: TEST_TIMEOUT_MS,
		stdio: "ignore",
		env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
	});
	return run.status === 0;
}

function hashOrder(items: readonly string[], seed: string, kind: string): string[] {
	const key = (s: string) =>
		new Bun.CryptoHasher("sha256").update(`${seed}\0${kind}\0${s}`).digest("hex");
	return [...items].sort((a, b) => key(a).localeCompare(key(b)) || a.localeCompare(b));
}

async function productionPython(root: string): Promise<string[]> {
	const inventory = await discoverSourceInventory(root);
	return inventory.files
		.filter((f) => f.language === "python" && f.sourceSet === "production")
		.map((f) => f.path);
}

/** One trial: inject into a fresh copy of `source`, re-run its tests, run the detectors. */
async function trial(
	pkg: string,
	source: string,
	kind: InjectionKind,
	repeat: number,
	seed: string,
	command: string | null,
): Promise<Trial> {
	const base = { pkg, kind, repeat, testsRun: command !== null };
	const root = await mkdtemp(join(tmpdir(), "trellis-injection-"));
	try {
		await cp(source, root, { recursive: true, filter: (p) => !p.includes(".git/") });
		const runSeed = `${seed}:${repeat}`;
		for (const file of hashOrder(await productionPython(root), runSeed, kind)) {
			const original = await readFile(join(root, file), "utf8");
			const injection = INJECTORS[kind](original, runSeed);
			if (injection === null) continue;
			await writeFile(join(root, file), injection.source);
			if (command !== null && !testsPass(root, command))
				return { ...base, status: "invalid", file, line: injection.line };
			const flagged = flagsInjection(await aposdFindingsIn(root), file, injection);
			return { ...base, status: flagged ? "detected" : "missed", file, line: injection.line };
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
			await cp(source, copy, { recursive: true, filter: (p) => !p.includes(".git/") });
			if (!testsPass(copy, command))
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
	for (const kind of options.kinds)
		for (let repeat = 0; repeat < options.repeats; repeat++)
			out.push(await trial(pkg, source, kind, repeat, options.seed, command));
	return out;
}

/** Per-kind recall: detected over injected-and-valid (invalid injections are not counted). */
export function summarize(trials: readonly Trial[], kinds: readonly InjectionKind[]): RecallRow[] {
	return kinds.map((kind) => {
		const mine = trials.filter((t) => t.kind === kind);
		const invalid = mine.filter((t) => t.status === "invalid").length;
		const counted = mine.filter((t) => t.status === "detected" || t.status === "missed");
		const detected = counted.filter((t) => t.status === "detected").length;
		const interval = wilson(detected, counted.length);
		return {
			kind,
			injected: counted.length,
			invalid,
			unverified: counted.filter((t) => !t.testsRun).length,
			detected,
			recall: counted.length === 0 ? null : detected / counted.length,
			low: interval.low,
			high: interval.high,
		};
	});
}

export function formatTable(rows: readonly RecallRow[]): string {
	const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
	const header = "kind                         injected  invalid  detected  recall  95% Wilson";
	const lines = rows.map(
		(r) =>
			`${r.kind.padEnd(28)} ${String(r.injected).padStart(8)}  ${String(r.invalid).padStart(7)}  ${String(r.detected).padStart(8)}  ${(r.recall === null ? "n/a" : pct(r.recall)).padStart(6)}  ${r.recall === null ? "n/a" : `[${pct(r.low)}, ${pct(r.high)}]`}`,
	);
	const unverified = rows.reduce((n, r) => n + r.unverified, 0);
	const note =
		unverified > 0
			? [
					`${unverified} counted injection(s) had their tests NOT run (no --test-command): unverified.`,
				]
			: [];
	return [header, ...lines, ...note].join("\n");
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

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const fixtures = option(args, "--fixtures");
	const prepared = option(args, "--prepared-root");
	if (fixtures === undefined && prepared === undefined)
		throw new Error("need --fixtures or --prepared-root");
	const seed = option(args, "--seed") ?? "trellis-injection-1";
	const repeats = Number(option(args, "--repeats") ?? "1");
	const only = option(args, "--kinds")?.split(",");
	const kinds = INJECTION_KINDS.filter((k) => only === undefined || only.includes(k));
	const explicit = option(args, "--test-command");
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
	const failed = trials.filter((t) => t.status === "baseline-failed" || t.status === "no-site");
	for (const t of failed) console.error(`  ${t.pkg} ${t.kind}: ${t.status}`);
	const json = option(args, "--json");
	if (json !== undefined)
		await writeFile(json, `${JSON.stringify({ seed, rows, trials }, null, "\t")}\n`);
}

if (import.meta.main) await main();
