/** Shared workspace helpers for the APOSD tests. */
import { afterEach } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../audit/index.ts";

export const roots: string[] = [];
export function cleanupRoots(): void {
	afterEach(async () => {
		await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
	});
}

export async function workspace(files: Record<string, string>, enabled = true): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "trellis-aposd-"));
	roots.push(root);
	await writeFile(join(root, "trellis.yaml"), `aposd:\n  enabled: ${enabled}\n`);
	for (const [name, content] of Object.entries(files)) await writeFile(join(root, name), content);
	return root;
}

export async function findings(files: Record<string, string>) {
	const report = await auditWorkspace(await workspace(files));
	return report.findings.filter((finding) => finding.kind.startsWith("aposd."));
}

export type Found = Awaited<ReturnType<typeof findings>>[number];
export const kind = (all: readonly Found[], name: string) => all.filter((f) => f.kind === name);
