import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditWorkspace } from "../../audit/index.ts";
import { cleanupRoots, roots } from "../../metrics/aposd-fixtures.ts";
import { runReview } from "../review.ts";

cleanupRoots();

describe("jev packets from a real report", () => {
	test("send the whole flagged class, masked, and mark nothing truncated", async () => {
		const root = await mkdtemp(join(tmpdir(), "trellis-jevrun-"));
		roots.push(root);
		await writeFile(join(root, "trellis.yaml"), "aposd:\n  enabled: true\n");
		const body = ["a", "b", "c", "d", "e", "f"]
			.map((n) => `    def ${n}(self, x):\n        return self.i.${n}(x)\n`)
			.join("");
		await writeFile(join(root, "w.py"), `class W:\n${body}`);
		const report = join(root, "report.json");
		await writeFile(report, JSON.stringify(await auditWorkspace(root)));
		const result = await runReview(report, { root, jev: { dryRun: true } });
		if (result.jev?.state !== "dry-run") throw new Error("expected a dry run");
		const packet = result.jev.packets.find((p) => p.kind === "aposd.pass-through-class");
		expect(packet?.truncated).toBe(false);
		const text = packet?.record.excerpts[0]?.text ?? "";
		expect(text).toContain("def f(self, x)");
		expect(text).toContain("class W:");
		expect(JSON.stringify(packet?.record)).not.toContain("w.py");
	});
});
