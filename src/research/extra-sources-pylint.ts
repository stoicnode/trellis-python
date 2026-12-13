/**
 * Pylint bad/good message examples (doc/data/messages/<c>/<symbol>/{bad,good}.py). Pylint is GPL
 * and reuse is unconfirmed, so the examples are fetched at run time into a temp directory and
 * never committed. Pairs give direction only.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "../audit/safe-git.ts";
import { type ExtraItem, extraId, type HostLog } from "./extra-sources.ts";
import type { HarnessKind } from "./model-harness.ts";

export const PYLINT_SYMBOLS: Readonly<Record<string, HarnessKind>> = {
	"broad-exception-caught": "exception-density",
	"bare-except": "exception-density",
	"try-except-raise": "exception-density",
	"raise-missing-from": "exception-density",
	"too-few-public-methods": "shallow-module",
	"useless-parent-delegation": "shallow-module",
};

const REMOTE = "https://github.com/pylint-dev/pylint.git";

/** Clone only the messages directory into `dir`; returns the pinned commit. Injectable in tests. */
export type PylintFetch = (dir: string) => Promise<string | null>;

export const cloneMessages: PylintFetch = async (dir) => {
	const clone = await runGit(dir, [
		"clone",
		"--depth",
		"1",
		"--filter=blob:none",
		"--sparse",
		REMOTE,
		"pylint",
	]);
	if (!clone.ok) return null;
	const root = join(dir, "pylint");
	const sparse = await runGit(root, ["sparse-checkout", "set", "doc/data/messages"]);
	if (!sparse.ok) return null;
	return (await runGit(root, ["rev-parse", "HEAD"])).out.trim();
};

async function firstPython(dir: string, name: string): Promise<string | null> {
	const single = await readFile(join(dir, `${name}.py`), "utf8").catch(() => null);
	if (single !== null) return single;
	const entries = await readdir(join(dir, name)).catch(() => []);
	const files = entries.filter((e) => e.endsWith(".py")).sort();
	const first = files[0];
	return first === undefined ? null : readFile(join(dir, name, first), "utf8");
}

/** Pairs found under a messages root; symbols without both a bad and a good example are skipped. */
export async function readPylintPairs(
	messagesRoot: string,
	revision: string,
): Promise<ExtraItem[]> {
	const items: ExtraItem[] = [];
	for (const category of await readdir(messagesRoot).catch(() => [])) {
		for (const symbol of await readdir(join(messagesRoot, category)).catch(() => [])) {
			const kind = PYLINT_SYMBOLS[symbol];
			if (kind === undefined) continue;
			const dir = join(messagesRoot, category, symbol);
			const bad = await firstPython(dir, "bad");
			const good = await firstPython(dir, "good");
			if (bad === null || good === null) continue;
			const pairId = extraId("pylint", symbol);
			const base = { source: "extra:pylint", kind, pairId, hint: symbol } as const;
			const meta = { symbol, revision };
			items.push(
				{
					...base,
					id: extraId("pylint", symbol, "bad"),
					role: "candidate-positive",
					text: bad,
					meta,
				},
				{
					...base,
					id: extraId("pylint", symbol, "good"),
					role: "paired-negative",
					text: good,
					meta,
				},
			);
		}
	}
	return items;
}

export async function harvestPylint(
	workDir: string,
	log: HostLog,
	fetchMessages: PylintFetch = cloneMessages,
): Promise<ExtraItem[]> {
	const revision = await fetchMessages(workDir);
	log.note("github.com", revision !== null, revision ?? "clone of pylint-dev/pylint failed");
	if (revision === null) return [];
	return readPylintPairs(join(workDir, "pylint", "doc", "data", "messages"), revision);
}
