/** One key per finding, shared by the model stages: path plus owner key when the finding has one, else its location (owner keys repeat across files). */
export function findingKey(f: {
	kind: string;
	path: string;
	line: number;
	ownerKey: string | null;
}): string {
	return f.ownerKey === null
		? `${f.kind}|${f.path}|${f.line}`
		: `${f.kind}|${f.path}|${f.ownerKey}`;
}

/** The same key from a report finding, whose owner key sits in its facts. */
export function reportFindingKey(f: {
	kind: string;
	path: string;
	range: { start: { line: number } };
	facts?: Record<string, unknown> | undefined;
}): string {
	const owner = f.facts?.ownerKey;
	return findingKey({
		kind: f.kind,
		path: f.path,
		line: f.range.start.line,
		ownerKey: typeof owner === "string" ? owner : null,
	});
}
