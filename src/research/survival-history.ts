/**
 * The git side of the survival test (research only). Checkouts are depth-1, so history is fetched
 * into a separate temp clone with `--shallow-since`; every call goes through the hardened runner,
 * which switches off repository-configured programs. The core in survival.ts stays pure.
 */

import { join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import type { ActHit } from "./survival-analysis.ts";
import { ACT_REF_PATTERN } from "./survival-text.ts";

export interface DeepenSpec {
	remote: string;
	pin: string;
	/** ISO date of the pin commit. */
	pinDate: string;
	workDir: string;
	name: string;
}

export interface Deepened {
	ok: boolean;
	root: string;
	/** Why history is unavailable (when `ok` is false). */
	reason: string | null;
	tip: string | null;
}

/** Injectable so tests and offline runs never touch the network. */
export type DeepenFn = (spec: DeepenSpec) => Promise<Deepened>;

const DAY_MS = 86_400_000;

const failed = (root: string, reason: string): Deepened => ({ ok: false, root, reason, tip: null });

/** Clone depth 1 without a checkout, then deepen back to the day before the pin. */
export const deepenClone: DeepenFn = async (spec) => {
	const root = join(spec.workDir, spec.name);
	const clone = await runGit(spec.workDir, [
		"clone",
		"--depth",
		"1",
		"--no-checkout",
		spec.remote,
		spec.name,
	]);
	if (!clone.ok) return failed(root, `clone refused: ${clone.err.trim().split("\n").pop()}`);
	const since = new Date(Date.parse(spec.pinDate) - DAY_MS).toISOString();
	const fetch = await runGit(root, ["fetch", `--shallow-since=${since}`, "origin"]);
	if (!fetch.ok) return failed(root, `fetch --shallow-since refused: ${fetch.err.trim()}`);
	const ancestor = await runGit(root, ["merge-base", "--is-ancestor", spec.pin, "HEAD"]);
	if (!ancestor.ok) return failed(root, "pin commit is not an ancestor of the fetched tip");
	const tip = await runGit(root, ["rev-parse", "HEAD"]);
	return { ok: true, root, reason: null, tip: tip.out.trim() };
};

/** Pin path to latest path for renames in `pin..tip`, with the scope prefix stripped. */
export async function renameMap(
	root: string,
	pin: string,
	tip: string,
	scope: string,
): Promise<Map<string, string>> {
	const result = await runGit(root, [
		"diff",
		"-M",
		"--name-status",
		"--no-ext-diff",
		"--no-textconv",
		"-l5000",
		pin,
		tip,
		"--",
		scope === "" ? "." : scope,
	]);
	const prefix = scope === "." || scope === "" ? "" : `${scope.replace(/\/$/, "")}/`;
	const map = new Map<string, string>();
	if (!result.ok) return map;
	for (const line of result.out.split("\n")) {
		const [status, from, to] = line.split("\t");
		if (!status?.startsWith("R") || from === undefined || to === undefined) continue;
		if (from.startsWith(prefix) && to.startsWith(prefix))
			map.set(from.slice(prefix.length), to.slice(prefix.length));
	}
	return map;
}

/** SHAs in `pin..tip` that touch the lines of `class owner` (as located at the tip). */
async function classTouches(
	root: string,
	range: { pin: string; tip: string },
	path: string,
	owner: string,
): Promise<Set<string> | null> {
	const result = await runGit(root, [
		"log",
		"--no-textconv",
		"--format=%H",
		`-L:^class ${owner}\\b:${path}`,
		`${range.pin}..${range.tip}`,
	]);
	if (!result.ok) return null;
	return new Set(result.out.split("\n").filter((line) => /^[0-9a-f]{40}$/.test(line)));
}

/**
 * Commits in `pin..tip` touching the unit's file whose subject or body names a simplifying change.
 * For a class the hit must also touch the class's lines: `git log -L` addresses the tip version,
 * so a class already gone at the tip keeps its file-level hits (the coarser reading).
 */
export async function actRefHits(
	root: string,
	range: { pin: string; tip: string },
	path: string,
	owner: string,
): Promise<ActHit[] | null> {
	const result = await runGit(root, [
		"log",
		"--no-textconv",
		"--format=%H%x1f%s%x1f%b%x1e",
		`${range.pin}..${range.tip}`,
		"--",
		path,
	]);
	if (!result.ok) return null;
	const hits: ActHit[] = [];
	for (const record of result.out.split("\x1e")) {
		const [sha, subject = "", body = ""] = record.trim().split("\x1f");
		if (sha !== undefined && sha !== "" && ACT_REF_PATTERN.test(`${subject}\n${body}`))
			hits.push({ sha, subject });
	}
	if (owner === "module" || hits.length === 0) return hits;
	const touching = await classTouches(root, range, path, owner);
	return touching === null ? hits : hits.filter((hit) => touching.has(hit.sha));
}
