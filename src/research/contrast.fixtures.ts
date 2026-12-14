/** Shared fixtures of the contrast tests: a real fixture package, with and without an injection. */
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Contrast } from "./contrast-types.ts";
import { TRIAGE_INJECTORS } from "./violation-injectors-triage.ts";

const FIXTURES = join(import.meta.dir, "../../corpus/aposd-injection-fixtures");

export interface Trees {
	root: string;
	/** The module that the injection made a routed violation. */
	file: string;
	pkg: string;
	contrast: Contrast;
	cleanup: () => Promise<void>;
}

async function pythonFiles(dir: string, base = ""): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(join(dir, base), { withFileTypes: true })) {
		const path = join(base, entry.name);
		if (entry.isDirectory()) out.push(...(await pythonFiles(dir, path)));
		else if (entry.name.endsWith(".py")) out.push(path);
	}
	return out.sort();
}

/**
 * `pre/<pkg>` holds a fixture package with blanket handlers injected into one module, `tip/<pkg>`
 * the unmodified package: the shape of a before/after pair, with a real routed violation before.
 */
export async function injectedTrees(): Promise<Trees> {
	const root = await mkdtemp(join(tmpdir(), "contrast-test-"));
	for (const pkg of ["inventory", "scheduler", "textstats"]) {
		const dir = join(FIXTURES, pkg);
		for (const file of await pythonFiles(dir)) {
			if (file.startsWith("tests")) continue;
			const injection = TRIAGE_INJECTORS["blanket-handlers"](
				await readFile(join(dir, file), "utf8"),
				"h1",
			);
			if (injection === null) continue;
			await cp(dir, join(root, "pre", pkg), { recursive: true });
			await cp(dir, join(root, "tip", pkg), { recursive: true });
			await writeFile(join(root, "pre", pkg, file), injection.source);
			const side = (tree: string) => ({
				repo: "r",
				dir: `${tree}/${pkg}`,
				path: file,
				owner: "module",
				line: 1,
			});
			return {
				root,
				file,
				pkg,
				cleanup: () => rm(root, { recursive: true, force: true }),
				contrast: {
					pairId: "pc-test",
					kind: "exception-density",
					source: "history",
					cluster: `r:${pkg}/${file}`,
					heldout: false,
					violation: { ...side("pre"), band: "needs-model" },
					clean: side("tip"),
					meta: { window: "24m" },
				},
			};
		}
	}
	throw new Error("no fixture accepts the blanket-handlers injection");
}
