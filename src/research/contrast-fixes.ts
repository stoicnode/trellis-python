/**
 * Source B of the real routed contrasts (research only): tooling for model-written minimal fixes
 * of the units a blind jury labelled `yes`. `prepareFixes` writes, per unit, a pristine `before`
 * copy of its scope and a `work.py` for the author model to edit (an author that is neither Liquid
 * nor GLM; this module authors nothing). `verifyFixes` then checks each edited file parses (the
 * repository parser's parse, not `py_compile`; run `python3 -m py_compile` separately), keeps
 * its public names with their parameter names, and that triage leaves routing (a move to `flag`
 * or growing band identifiers is rejected) or shrinks its band identifiers; a fix that stays
 * routed identically is rejected. `before/` and `tasks.json` are re-checked against the hashes
 * recorded at prepare time. Accepted fixes get an `after` copy of the scope and a candidate.
 */

import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { parsePython } from "../python/parser.ts";
import { type TriageScan, triageRecordsIn } from "./aposd-triage.ts";
import { isInside, safeDir, safeFile } from "./contrast-paths.ts";
import { type Contrast, contrastSchema } from "./contrast-types.ts";
import { locateIn, manifestSchema } from "./harness-items-real.ts";
import { routedEntrySchema, routedId } from "./harness-routed.ts";
import { parse } from "./violation-injectors.ts";

export const taskSchema = z.strictObject({
	id: z.string().min(1),
	kind: z.enum(["shallow-module", "exception-density"]),
	repo: z.string().min(1),
	/** Path inside the scope directory: what triage reports. */
	path: z.string().min(1),
	/** Path inside the repository (scope prefix included), for the report. */
	repoPath: z.string().min(1),
	owner: z.string().min(1),
	line: z.number().int().positive(),
	/** The file's public names (owner keys) before the fix, which the fix must keep. */
	publicNames: z.array(z.string()),
	originalSha256: z.string(),
});
export type FixTask = z.infer<typeof taskSchema>;

export const INSTRUCTIONS = `# Minimal fixes for jury-yes units (Source B)

For each directory \`<id>/\` edit ONLY \`<id>/work.py\` (a copy of the unit's file; \`<id>/before/\`
is the untouched original scope, do not edit it). Make the smallest edit that defines the design
problem out of existence while preserving behaviour and keeping the rest of the module identical:

- exception-density: aggregate or remove handling so the module handles errors in fewer places
  (one handler for a repeated pattern, let the error propagate where the handler only re-raises or
  swallows, use a single exception type instead of many);
- shallow-module: merge or inline the thin class, or give it real behaviour of its own.

Rules: keep every public name (functions, classes, methods) and its parameters; do not touch
other files; do not rename anything; no new dependencies; the file must still parse. The author
must not be Liquid or GLM (use Claude Opus). Then run \`bun scripts/aposd-contrast-fixes.ts verify\`.
`;

const keep = (src: string): boolean => {
	try {
		const info = lstatSync(src);
		return info.isDirectory() || (info.isFile() && src.endsWith(".py"));
	} catch {
		return false;
	}
};

const PARAM_MARK = {
	positional: "",
	"keyword-only": "kw:",
	"var-positional": "*",
	"var-keyword": "**",
} as const;

/** Public names: owner keys of non-private callables (with parameter names) and classes. */
export function publicNames(text: string): string[] | null {
	const facts = parse(text);
	if (facts === null) return null;
	return [
		...facts.callables
			.filter((c) => c.isPublic)
			.map(
				(c) => `def:${c.ownerKey}(${c.params.map((p) => PARAM_MARK[p.kind] + p.name).join(",")})`,
			),
		...facts.classes.filter((c) => c.isPublic).map((c) => `class:${c.ownerKey}`),
	].sort();
}

/** Where the hash of `tasks.json` is recorded at prepare time. */
export const TASKS_HASH = "tasks.sha256";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

async function taskOf(
	entry: z.infer<typeof routedEntrySchema>,
	preparedRoot: string,
	manifest: z.infer<typeof manifestSchema>,
) {
	if (entry.id !== routedId(entry.repo, entry.path, entry.line, entry.kind)) return null;
	const where = locateIn(preparedRoot, manifest, {
		repository: entry.repo,
		path: entry.path,
		startLine: entry.line,
	});
	if (where === null) return null;
	const text = await readFile(join(where.root, where.path), "utf8").catch(() => null);
	const names = text === null ? null : publicNames(text);
	const classes = text === null ? [] : (parse(text)?.classes ?? []);
	const owner =
		entry.kind === "exception-density"
			? "module"
			: classes.find((c) => c.range.start.line === entry.line)?.name;
	if (text === null || names === null || owner === undefined) return null;
	const task: FixTask = {
		id: entry.id,
		kind: entry.kind,
		repo: entry.repo,
		path: where.path,
		repoPath: entry.path,
		owner,
		line: entry.kind === "exception-density" ? 1 : entry.line,
		publicNames: names,
		originalSha256: sha(text),
	};
	return { task, root: where.root, text };
}

export interface Prepared {
	tasks: FixTask[];
	/** `yes` entries that could not be re-located or whose id did not match its fields. */
	unlocatable: number;
	/** Entries not labelled `yes` (not fixed). */
	notYes: number;
}

/** Write a work directory for every `yes` unit of the routed labels. Reads only the given paths. */
export async function prepareFixes(options: {
	routedPath: string;
	preparedRoot: string;
	manifestPath: string;
	outDir: string;
}): Promise<Prepared> {
	const entries = z
		.array(routedEntrySchema)
		.parse(JSON.parse(await readFile(options.routedPath, "utf8")));
	const manifest = manifestSchema.parse(JSON.parse(await readFile(options.manifestPath, "utf8")));
	const out = resolve(options.outDir);
	await mkdir(out, { recursive: true, mode: 0o700 });
	const prepared: Prepared = { tasks: [], unlocatable: 0, notYes: 0 };
	for (const entry of entries) {
		if (entry.label !== "yes") {
			prepared.notYes += 1;
			continue;
		}
		const found = await taskOf(entry, resolve(options.preparedRoot), manifest);
		if (found === null) {
			prepared.unlocatable += 1;
			continue;
		}
		const dir = join(out, found.task.id);
		await cp(found.root, join(dir, "before"), { recursive: true, filter: keep });
		await writeFile(join(dir, "work.py"), found.text);
		await writeFile(join(dir, "task.json"), `${JSON.stringify(found.task, null, "\t")}\n`);
		prepared.tasks.push(found.task);
	}
	prepared.tasks.sort((a, b) => (a.id < b.id ? -1 : 1));
	await writeFile(join(out, "TASK.md"), INSTRUCTIONS);
	const listing = `${JSON.stringify(prepared.tasks, null, "\t")}\n`;
	await writeFile(join(out, "tasks.json"), listing);
	await writeFile(join(out, TASKS_HASH), `${sha(listing)}\n`);
	return prepared;
}

export interface Verdict {
	id: string;
	accepted: boolean;
	reasons: string[];
}

interface Routing {
	band: string;
	bands: string[];
}

function routingOf(scan: TriageScan, task: FixTask): Routing | null {
	const triage =
		task.kind === "shallow-module"
			? scan.shallow.find((r) => r.path === task.path && r.className === task.owner)?.triage
			: scan.density.find((r) => r.path === task.path)?.triage;
	return triage === undefined ? null : { band: triage.band, bands: [...triage.bands] };
}

/**
 * Why a fix is not accepted on triage grounds, or null. Accepted: the unit is no longer recorded or
 * is `exempt`, or it keeps its band with a strictly smaller subset of band identifiers. A move to
 * `flag` (or any other band), grown or unchanged identifiers are rejected.
 */
export function triageReason(before: Routing | null, after: Routing | null): string | null {
	if (before === null || before.band === "exempt") return "the original unit was not routed";
	if (after === null || after.band === "exempt") return null;
	if (after.band !== before.band)
		return `moved from ${before.band} to ${after.band}, not out of routing`;
	if (!after.bands.every((b) => before.bands.includes(b)))
		return `band identifiers grew (${before.bands.join("+")} to ${after.bands.join("+")})`;
	return after.bands.length < before.bands.length
		? null
		: `still ${after.band} ${after.bands.join("+")}: routed as before`;
}

function lineIn(text: string, task: FixTask): number | null {
	if (task.kind === "exception-density") return 1;
	return parse(text)?.classes.find((c) => c.name === task.owner)?.range.start.line ?? null;
}

/** Why an edited file fails the cheap checks (exists, changed, parses, same public names), or null. */
function precheck(edited: string | null, task: FixTask): string | null {
	if (edited === null) return "work.py is missing";
	if (sha(edited) === task.originalSha256) return "work.py is unchanged";
	if (parsePython("work.py", edited).diagnostics.length > 0) return "work.py does not parse";
	if (publicNames(edited)?.join("\0") !== task.publicNames.join("\0"))
		return "public names changed";
	return lineIn(edited, task) === null ? `${task.owner} is gone` : null;
}

function candidateOf(task: FixTask, band: string, line: number): Contrast {
	const side = (tree: string, at: number) => ({
		repo: task.repo,
		dir: `${task.id}/${tree}`,
		path: task.path,
		owner: task.owner,
		line: at,
	});
	return contrastSchema.parse({
		pairId: `fx-${task.id}`,
		kind: task.kind,
		source: "fixes",
		cluster: `${task.repo}:${task.repoPath}`,
		heldout: false,
		violation: { ...side("before", task.line), band },
		clean: side("after", line),
		meta: { route: "model-written minimal fix" },
	});
}

const readSafe = async (dir: string, rel: string): Promise<string | null> => {
	const file = await safeFile(dir, rel);
	return file === null ? null : await readFile(file, "utf8").catch(() => null);
};

async function verifyOne(
	root: string,
	task: FixTask,
): Promise<{ verdict: Verdict; candidate: Contrast | null }> {
	const rejected = (why: string) => ({
		verdict: { id: task.id, accepted: false, reasons: [why] },
		candidate: null,
	});
	const dir = await safeDir(root, task.id);
	if (dir === null) return rejected("the task directory is missing or outside the fixes directory");
	const original = await readSafe(join(dir, "before"), task.path);
	if (original === null || sha(original) !== task.originalSha256)
		return rejected("before/ does not match the prepared original");
	const edited = await readSafe(dir, "work.py");
	const bad = precheck(edited, task);
	if (bad !== null || edited === null) return rejected(bad ?? "work.py is missing");
	const after = join(dir, "after");
	if (!isInside(after, join(after, task.path))) return rejected("the unit path escapes the scope");
	await rm(after, { recursive: true, force: true });
	await cp(join(dir, "before"), after, { recursive: true });
	await writeFile(join(after, task.path), edited);
	const was = routingOf(await triageRecordsIn(join(dir, "before")), task);
	const why = triageReason(was, routingOf(await triageRecordsIn(after), task));
	if (why !== null) return rejected(why);
	return {
		verdict: { id: task.id, accepted: true, reasons: [] },
		candidate: candidateOf(task, was?.band ?? "needs-model", lineIn(edited, task) ?? task.line),
	};
}

/** Verify every edited work file under `dir`; accepted fixes also get an `after` tree. */
export async function verifyFixes(
	dir: string,
): Promise<{ verdicts: Verdict[]; candidates: Contrast[] }> {
	const root = resolve(dir);
	const listing = await readFile(join(root, "tasks.json"), "utf8");
	const recorded = (await readFile(join(root, TASKS_HASH), "utf8").catch(() => "")).trim();
	if (recorded !== sha(listing))
		throw new Error("tasks.json does not match the hash recorded at prepare time");
	const tasks = z.array(taskSchema).parse(JSON.parse(listing));
	const verdicts: Verdict[] = [];
	const candidates: Contrast[] = [];
	for (const task of tasks) {
		const done = await verifyOne(root, task);
		verdicts.push(done.verdict);
		if (done.candidate !== null) candidates.push(done.candidate);
	}
	return { verdicts, candidates };
}
