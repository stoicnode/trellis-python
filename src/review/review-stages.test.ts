import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../audit/index.ts";
import { cleanupRoots, roots } from "../metrics/aposd-fixtures.ts";
import { runReview } from "./review.ts";

cleanupRoots();

async function reportFor(): Promise<{ root: string; report: string }> {
	const root = await mkdtemp(join(tmpdir(), "trellis-stages-"));
	roots.push(root);
	await writeFile(join(root, "trellis.yaml"), "aposd:\n  enabled: true\n");
	await writeFile(
		join(root, "w.py"),
		"class W:\n    def a(self, x):\n        return self.i.a(x)\n    def b(self, x):\n        return self.i.b(x)\n    def c(self, x):\n        return self.i.c(x)\n",
	);
	const report = join(root, "report.json");
	await writeFile(report, JSON.stringify(await auditWorkspace(root)));
	return { root, report };
}

describe("review with model stages", () => {
	test("a jev dry run attaches the packets that would be sent and sends nothing", async () => {
		const { root, report } = await reportFor();
		const result = await runReview(report, { root, jev: { dryRun: true } });
		expect(result.jev).toMatchObject({ state: "dry-run" });
		expect(result.jev?.state === "dry-run" && result.jev.packets.map((p) => p.kind)).toContain(
			"aposd.pass-through-class",
		);
		expect(result.counts.blocking).toBe(0);
		const plain = await runReview(report, { root });
		expect([plain.jev, plain.haiku]).toEqual([null, null]);
	});

	test("a haiku dry run lists the modules with findings and sends nothing", async () => {
		const { root, report } = await reportFor();
		const result = await runReview(report, { root, haiku: { dryRun: true } });
		expect(result.haiku).toMatchObject({ state: "dry-run" });
		expect(result.haiku?.state === "dry-run" && result.haiku.requests.map((r) => r.files)).toEqual([
			["w.py"],
		]);
	});
});
