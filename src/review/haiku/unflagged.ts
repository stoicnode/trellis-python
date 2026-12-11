/**
 * Candidates for the opt-in sweep of modules the rules did not flag: the largest production
 * Python files with no finding, because that is where a design problem that no detector
 * covers is most likely and most expensive. Only lists and measures files; nothing is sent here.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isTestPath } from "../test-path.ts";

const SKIP_DIRS = new Set([
	".git",
	".hg",
	".venv",
	"venv",
	"env",
	"node_modules",
	"__pycache__",
	"build",
	"dist",
	"site-packages",
	".tox",
]);
/** Directories visited at most; bounds the walk on very large trees. */
const MAX_VISITED = 2000;
/** Below this many non-blank lines a module has too little design to review. */
export const MIN_UNFLAGGED_LINES = 40;

function isCandidate(name: string, rel: string): boolean {
	return name.endsWith(".py") && name !== "__init__.py" && !isTestPath(rel);
}

function isWalkable(name: string): boolean {
	return !SKIP_DIRS.has(name) && !name.startsWith(".");
}

interface Walked {
	dirs: string[];
	files: string[];
}

async function walkOne(root: string, dir: string): Promise<Walked> {
	const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
	const walked: Walked = { dirs: [], files: [] };
	for (const entry of entries) {
		const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
		if (entry.isDirectory() && isWalkable(entry.name)) walked.dirs.push(rel);
		else if (entry.isFile() && isCandidate(entry.name, rel)) walked.files.push(rel);
	}
	return walked;
}

async function pythonFiles(root: string): Promise<string[]> {
	const found: string[] = [];
	const pending = [""];
	for (let visited = 0; pending.length > 0 && visited < MAX_VISITED; visited += 1) {
		const walked = await walkOne(root, pending.pop() ?? "");
		pending.push(...walked.dirs);
		found.push(...walked.files);
	}
	return found;
}

/** Largest first, ties by path, so the choice is deterministic. */
export async function unflaggedModules(
	root: string,
	flagged: ReadonlySet<string>,
	limit: number,
): Promise<string[]> {
	const sized: { path: string; lines: number }[] = [];
	for (const path of await pythonFiles(root)) {
		if (flagged.has(path)) continue;
		const text = await readFile(join(root, path), "utf8").catch(() => "");
		const lines = text.split("\n").filter((line) => line.trim() !== "").length;
		if (lines >= MIN_UNFLAGGED_LINES) sized.push({ path, lines });
	}
	sized.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
	return sized.slice(0, limit).map((s) => s.path);
}
