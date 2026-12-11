/**
 * Gate classification of one change (pure). A change that is rename-only,
 * touches no Python source, or is tiny with no public-surface delta is exempt;
 * anything else is gated and needs a design note. The surface check is textual
 * (added/removed public `def`/`class` lines and `__all__`), a stated approximation.
 */

export interface ChangedFile {
	path: string;
	status: "A" | "M" | "D" | "R";
	/** Git similarity percentage for a rename, else null. */
	similarity: number | null;
	added: string[];
	removed: string[];
}

export interface GateResult {
	status: "exempt" | "gated";
	reasons: string[];
	pythonFiles: number;
	changedLines: number;
	surfaceDelta: string[];
}

export const GATE_THRESHOLDS = { exemptMaxLines: 5 } as const;

const DEFINITION = /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z]\w*)/;

/** Non-blank, non-comment lines: the executable lines a diff really moves. */
export function executableLines(lines: readonly string[]): number {
	return lines.filter((line) => line.trim() !== "" && !line.trim().startsWith("#")).length;
}

export function changedLinesOf(file: ChangedFile): number {
	return executableLines(file.added) + executableLines(file.removed);
}

function surfaceOf(file: ChangedFile): string[] {
	const found = new Set<string>();
	if (file.status === "A" && executableLines(file.added) > 0) found.add(`new module ${file.path}`);
	for (const line of [...file.added, ...file.removed]) {
		const name = DEFINITION.exec(line)?.[1];
		if (name !== undefined) found.add(`${file.path}: ${name}`);
		if (line.includes("__all__")) found.add(`${file.path}: __all__`);
	}
	return [...found].sort();
}

const isPython = (file: ChangedFile): boolean => file.path.endsWith(".py");

export function classifyChange(files: readonly ChangedFile[]): GateResult {
	const python = files.filter(isPython);
	const changedLines = python.reduce((sum, file) => sum + changedLinesOf(file), 0);
	const surfaceDelta = python.flatMap(surfaceOf);
	const base = { pythonFiles: python.length, changedLines, surfaceDelta };
	if (python.length === 0)
		return { ...base, status: "exempt", reasons: ["touches no Python source"] };
	if (python.every((f) => f.status === "R" && f.similarity === 100 && changedLinesOf(f) === 0))
		return { ...base, status: "exempt", reasons: ["rename only"] };
	if (changedLines <= GATE_THRESHOLDS.exemptMaxLines && surfaceDelta.length === 0)
		return {
			...base,
			status: "exempt",
			reasons: [`${changedLines} executable lines changed with no public-surface delta`],
		};
	return {
		...base,
		status: "gated",
		reasons: [
			...(surfaceDelta.length > 0 ? [`public surface changed (${surfaceDelta.length})`] : []),
			...(changedLines > GATE_THRESHOLDS.exemptMaxLines
				? [`${changedLines} executable lines changed (limit ${GATE_THRESHOLDS.exemptMaxLines})`]
				: []),
		],
	};
}

const DESIGN_NOTE = /^#{1,6}\s*design note\b/im;

/** A `## Design note` heading in the PR body or any commit message. */
export function hasDesignNote(text: string): boolean {
	return DESIGN_NOTE.test(text);
}
