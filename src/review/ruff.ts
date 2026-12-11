/**
 * Ruff evidence for `trellis review --ruff` (APOSD build step 4): naming,
 * annotation, docstring and commented-out-code findings from the Ruff linter,
 * attached to the review as unscored evidence. It never feeds the sloppiness
 * index, the rule table or the exit code.
 *
 * Ruff is a standalone binary with no npm distribution, so it cannot use the
 * npm-launcher pin manifest in `src/providers/manifest.ts`. Instead the binary
 * is found by trellis (`Bun.which`, never from the target or a flag), its
 * `--version` must equal one of {@link RUFF_SUPPORTED_VERSIONS}, and it runs
 * through the controlled process runner: fixed argv, empty environment,
 * `--isolated` (target `pyproject.toml`/`ruff.toml` are never read), no cache,
 * bounded time and output. Failures are located evidence, never exceptions.
 */
import { isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import { pinnedExecutable, runControlledProcess } from "../providers/process.ts";

/** Minor series (0.x) whose JSON output this adapter was exercised against. */
export const RUFF_SUPPORTED_SERIES: readonly string[] = ["0.16", "0.17"];
export const RUFF_ADAPTER_VERSION = "1.0.0";

const CATEGORY_BY_PREFIX = [
	["ERA", "commented-out-code"],
	["ANN", "annotations"],
	["N", "naming"],
	["D", "docstrings"],
] as const;
export type RuffCategory = (typeof CATEGORY_BY_PREFIX)[number][1];
// Only rules about design information: missing docstrings (not docstring style), return
// annotations (not every argument), naming and commented-out code. Anything broader buries the signal.
const SELECT = "ERA,N,ANN2,D100,D101,D102,D103,D104,D105,D106,D107";
const MAX_FILES = 500;

export interface RuffItem {
	path: string;
	line: number;
	code: string;
	category: RuffCategory;
	message: string;
}

export type RuffEvidence =
	| {
			state: "complete";
			version: string;
			select: string;
			files: number;
			items: RuffItem[];
			counts: Record<RuffCategory, number>;
	  }
	| { state: "unavailable" | "incomplete" | "not-applicable"; reason: string };

export interface RuffOptions {
	/** Test seam: an absolute path used instead of the `ruff` found on PATH. */
	executable?: string;
	timeoutMs?: number;
	maxOutputBytes?: number;
}

const rawSchema = z.array(
	z.object({
		code: z.string(),
		message: z.string(),
		filename: z.string(),
		location: z.object({ row: z.number().int().positive() }),
	}),
);

function categoryOf(code: string): RuffCategory | null {
	const match = CATEGORY_BY_PREFIX.find(([prefix]) => code.startsWith(prefix));
	return match === undefined ? null : match[1];
}

/** Tests are skipped: missing docstrings and naming there are not design signal. */
export function isTestFile(path: string): boolean {
	return (
		/(^|\/)(tests?|testing)\//.test(path) ||
		/(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(path)
	);
}

function safeFiles(root: string, files: readonly string[]): string[] | null {
	const out = new Set<string>();
	for (const file of files) {
		const rel = relative(root, resolve(root, file));
		if (isAbsolute(file) || rel.startsWith("..") || rel === "" || !file.endsWith(".py"))
			return null;
		if (!isTestFile(rel)) out.add(rel);
	}
	return [...out].sort();
}

function normalise(root: string, raw: z.infer<typeof rawSchema>): RuffItem[] | null {
	const items: RuffItem[] = [];
	for (const entry of raw) {
		const category = categoryOf(entry.code);
		const path = relative(root, entry.filename);
		if (category === null || path.startsWith("..") || isAbsolute(path)) return null;
		items.push({
			path,
			line: entry.location.row,
			code: entry.code,
			category,
			message: entry.message,
		});
	}
	return items.sort(
		(a, b) =>
			(a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
			a.line - b.line ||
			(a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
	);
}

type Limits = { timeoutMs: number; maxOutputBytes: number };
type Exe = ReturnType<typeof pinnedExecutable>;

async function supportedVersion(
	exe: Exe,
	limits: Limits,
): Promise<{ version: string } | { reason: string }> {
	const ver = await runControlledProcess(exe, { args: ["--version"], env: {}, ...limits });
	const reported = ver.outcome.kind === "exited" ? ver.stdout.trim() : "";
	const version = /^ruff (\d+\.\d+\.\d+)$/.exec(reported)?.[1];
	if (
		version !== undefined &&
		RUFF_SUPPORTED_SERIES.includes(version.split(".").slice(0, 2).join("."))
	)
		return { version };
	return {
		reason: `unsupported ruff version ${JSON.stringify(reported)}; supported series: ${RUFF_SUPPORTED_SERIES.join(", ")}`,
	};
}

function evidenceOf(root: string, stdout: string): { items: RuffItem[] } | { reason: string } {
	let parsed: z.infer<typeof rawSchema>;
	try {
		parsed = rawSchema.parse(JSON.parse(stdout));
	} catch {
		return { reason: "ruff output was not the expected JSON" };
	}
	const items = normalise(root, parsed);
	return items === null
		? { reason: "ruff reported a file outside the root or an unknown rule" }
		: { items };
}

/** Run Ruff over `files` (root-relative `.py` paths) and return unscored evidence. */
export async function runRuff(
	rootDir: string,
	files: readonly string[],
	options: RuffOptions = {},
): Promise<RuffEvidence> {
	const root = resolve(rootDir);
	const targets = safeFiles(root, files);
	if (targets === null)
		return { state: "incomplete", reason: "a file to check is not a root-relative .py path" };
	if (targets.length === 0)
		return { state: "not-applicable", reason: "no non-test Python files to check" };
	if (targets.length > MAX_FILES)
		return { state: "incomplete", reason: `more than ${MAX_FILES} files; narrow the review` };
	const path = options.executable ?? Bun.which("ruff");
	if (path === null || path === undefined)
		return { state: "unavailable", reason: "ruff is not installed (not found on PATH)" };
	const limits = {
		timeoutMs: options.timeoutMs ?? 60_000,
		maxOutputBytes: options.maxOutputBytes ?? 4_000_000,
	};
	const exe = pinnedExecutable("ruff", path);
	const checked = await supportedVersion(exe, limits);
	if ("reason" in checked) return { state: "unavailable", reason: checked.reason };
	const run = await runControlledProcess(exe, {
		args: [
			"check",
			"--isolated",
			"--no-cache",
			"--output-format",
			"json",
			"--select",
			SELECT,
			"--",
			...targets,
		],
		cwd: root,
		env: {},
		...limits,
	});
	const finished =
		run.outcome.kind === "exited" && (run.outcome.exitCode === 0 || run.outcome.exitCode === 1);
	if (!finished)
		return {
			state: "incomplete",
			reason: "ruff did not finish cleanly (limit, signal or error exit)",
		};
	const result = evidenceOf(root, run.stdout);
	if ("reason" in result) return { state: "incomplete", reason: result.reason };
	const counts: Record<RuffCategory, number> = {
		"commented-out-code": 0,
		annotations: 0,
		naming: 0,
		docstrings: 0,
	};
	for (const item of result.items) counts[item.category] += 1;
	return {
		state: "complete",
		version: checked.version,
		select: SELECT,
		files: targets.length,
		items: result.items,
		counts,
	};
}
