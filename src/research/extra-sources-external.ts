/**
 * MIT fixtures under corpus/aposd-external/<name>/ (tryceratops). Single-function exception shapes:
 * useful as unit tests of facts and exempt probes, not as module positives. Rule ids come from the
 * file names and are hints only; a jury labels the module-level question.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ExtraItem, extraId } from "./extra-sources.ts";

async function pythonFiles(dir: string, prefix = ""): Promise<string[]> {
	const found: string[] = [];
	for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
		a.name < b.name ? -1 : 1,
	)) {
		const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
		if (entry.isDirectory()) found.push(...(await pythonFiles(join(dir, entry.name), path)));
		else if (entry.name.endsWith(".py")) found.push(path);
	}
	return found;
}

export async function loadTryceratops(root: string): Promise<ExtraItem[]> {
	const base = join(root, "tryceratops");
	const items: ExtraItem[] = [];
	for (const path of await pythonFiles(base)) {
		const rule = path.replace(/\.py$/, "").split("/").pop() ?? path;
		items.push({
			id: extraId("tryceratops", path),
			source: "extra:tryceratops",
			kind: "exception-density",
			role: "fixture",
			pairId: null,
			text: await readFile(join(base, path), "utf8"),
			hint: rule,
			meta: { path },
		});
	}
	return items;
}
