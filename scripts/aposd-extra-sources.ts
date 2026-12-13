#!/usr/bin/env bun
/**
 * Build the extra example pools for a blind jury (research only; outside `trellis audit`).
 * Writes `<out>/<source>.blind.json` (id, kind, question, excerpt), `<out>/<source>.key.json`
 * and `<out>/run-log.json` (the hosts the fetchers hit). Outputs go outside the repository.
 *   bun scripts/aposd-extra-sources.ts external --out <dir>
 *   bun scripts/aposd-extra-sources.ts pylint   --out <dir>
 *   bun scripts/aposd-extra-sources.ts hf       --out <dir> [--max-rows N] [--ids-out <file>]
 *   bun scripts/aposd-extra-sources.ts commits  --out <dir> --prepared-root <dir> [--manifest <f>]
 * See docs/research/aposd-evaluation/sources.md.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runGit } from "../src/audit/safe-git.ts";
import { blindItems, type ExtraItem, HostLog, keyRows } from "../src/research/extra-sources.ts";
import { mineRepository } from "../src/research/extra-sources-commits.ts";
import { loadTryceratops } from "../src/research/extra-sources-external.ts";
import { harvestHf, idRows } from "../src/research/extra-sources-hf.ts";
import { harvestPylint } from "../src/research/extra-sources-pylint.ts";
import { assertOutsideRepo, defaultEnv, parseFlags } from "../src/research/harness-args.ts";
import { deepenClone } from "../src/research/survival-history.ts";

const root = defaultEnv().root;
const log = new HostLog();

function write(path: string, value: unknown): void {
	writeFileSync(path, `${JSON.stringify(value, null, "\t")}\n`);
}

async function commitItems(prepared: string, manifestPath: string): Promise<ExtraItem[]> {
	type Manifest = {
		repositories: Array<{
			id: string;
			remote: string;
			commit: string;
			scopes: Array<{ path: string }>;
		}>;
	};
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
	const work = mkdtempSync(join(tmpdir(), "extra-commits-"));
	const items: ExtraItem[] = [];
	try {
		for (const repo of manifest.repositories) {
			const date = (
				await runGit(join(prepared, repo.id), ["show", "-s", "--format=%cI", repo.commit])
			).out.trim();
			const deep = await deepenClone({
				remote: repo.remote,
				pin: repo.commit,
				pinDate: date,
				workDir: work,
				name: repo.id,
			});
			log.note("github.com", deep.ok, `${repo.id}: ${deep.reason ?? "deepened"}`);
			if (!deep.ok || deep.tip === null) continue;
			for (const scope of repo.scopes)
				items.push(
					...(await mineRepository(
						repo.id,
						deep.root,
						{ pin: repo.commit, tip: deep.tip, scope: scope.path },
						60,
					)),
				);
		}
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	return items;
}

async function collect(name: string, values: Map<string, string>): Promise<ExtraItem[]> {
	if (name === "external") return loadTryceratops(resolve(root, "corpus/aposd-external"));
	if (name === "hf") {
		const result = await harvestHf(
			(url) => fetch(url),
			log,
			Number(values.get("--max-rows") ?? "5000"),
		);
		const ids = values.get("--ids-out");
		if (ids !== undefined) write(resolve(ids), idRows(result.items));
		return result.items;
	}
	const work = mkdtempSync(join(tmpdir(), "extra-"));
	try {
		if (name === "pylint") return await harvestPylint(work, log);
		if (name === "commits") {
			const prepared = values.get("--prepared-root");
			if (prepared === undefined) throw new Error("--prepared-root is required");
			return await commitItems(
				resolve(prepared),
				resolve(root, values.get("--manifest") ?? "corpus/python-calibration/manifest.json"),
			);
		}
		throw new Error(`unknown source ${name}`);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

try {
	const [name = "", ...rest] = process.argv.slice(2);
	const { values } = parseFlags(rest, {
		values: ["--out", "--prepared-root", "--manifest", "--max-rows", "--ids-out"],
		bools: ["--allow-in-repo"],
	});
	const out = resolve(values.get("--out") ?? "");
	if (!values.has("--out")) throw new Error("--out is required");
	assertOutsideRepo(out, root, rest.includes("--allow-in-repo"));
	mkdirSync(out, { recursive: true });
	const items = await collect(name, values);
	write(join(out, `${name}.blind.json`), blindItems(items));
	write(join(out, `${name}.key.json`), keyRows(items));
	write(join(out, "run-log.json"), log.entries);
	console.error(`${name}: ${items.length} items; hosts: ${JSON.stringify(log.entries)}`);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
