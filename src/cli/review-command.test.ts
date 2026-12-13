import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { auditWorkspace } from "../audit/index.ts";
import { CliError, FailOnExit, renderError } from "./output.ts";
import { registerReview } from "./review.ts";

const dirs: string[] = [];
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const FORWARDER = [
	"class W:",
	"    def a(self, x):",
	"        return self.i.a(x)",
	"    def b(self, x):",
	"        return self.i.b(x)",
	"    def c(self, x):",
	"        return self.i.c(x)",
	"",
].join("\n");

const BLOCK_YAML = `aposd:
  enabled: true
review:
  rules:
    - id: block-class
      kind: aposd.pass-through-class
      when:
        - { fact: forwarders.length, op: gte, value: 3 }
      outcome: blocking
      cost: "{forwarders.length} forwarders"
`;

async function savedReport(yaml: string): Promise<{ root: string; report: string }> {
	const root = await mkdtemp(join(tmpdir(), "trellis-review-cli-"));
	dirs.push(root);
	await writeFile(join(root, "trellis.yaml"), yaml);
	await writeFile(join(root, "w.py"), FORWARDER);
	const report = join(root, "report.json");
	await writeFile(report, JSON.stringify(await auditWorkspace(root)));
	return { root, report };
}

/** Run the CLI in-process, capturing what it writes to stdout and stderr. */
async function runInProcess(args: string[]): Promise<{ code: number; out: string; err: string }> {
	const outWrite = process.stdout.write.bind(process.stdout);
	const errWrite = process.stderr.write.bind(process.stderr);
	let out = "";
	let err = "";
	process.stdout.write = ((chunk: string | Uint8Array) => {
		out += String(chunk);
		return true;
	}) as typeof process.stdout.write;
	process.stderr.write = ((chunk: string | Uint8Array) => {
		err += String(chunk);
		return true;
	}) as typeof process.stderr.write;
	try {
		const program = new Command().option("--json").option("--md").exitOverride();
		registerReview(program);
		try {
			await program.parseAsync(["bun", "trellis", ...args]);
			return { code: 0, out, err };
		} catch (error) {
			if (error instanceof FailOnExit) {
				for (const reason of error.reasons) err += `trellis: ${reason}\n`;
				return { code: error.code, out, err };
			}
			if (error instanceof CliError) return { code: renderError(error, "human"), out, err };
			throw error;
		}
	} finally {
		process.stdout.write = outWrite;
		process.stderr.write = errWrite;
	}
}

describe("trellis review command", () => {
	test("prints the terminal review and exits 0 when nothing blocks", async () => {
		const { root, report } = await savedReport("aposd:\n  enabled: true\n");
		const result = await runInProcess(["review", report, "--root", root]);
		expect(result.code).toBe(0);
		expect(result.out).toContain("APOSD review");
	});

	test("emits JSON and exits 2 with blocking reasons when a rule blocks", async () => {
		const { root, report } = await savedReport(BLOCK_YAML);
		const result = await runInProcess(["review", report, "--root", root, "--json"]);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.out).counts.blocking).toBe(1);
		expect(result.err).toContain("blocking aposd.pass-through-class at w.py");
	});

	test("emits markdown and honours --config", async () => {
		const { root, report } = await savedReport("aposd:\n  enabled: true\n");
		await writeFile(join(root, "alt.yaml"), BLOCK_YAML);
		const result = await runInProcess([
			"review",
			report,
			"--root",
			root,
			"--md",
			"--config",
			join(root, "alt.yaml"),
		]);
		expect(result.out).toContain("# APOSD review");
		expect(result.code).toBe(2);
	});

	test("runs the optional stages as dry runs and reports them", async () => {
		const { root, report } = await savedReport("aposd:\n  enabled: true\n");
		const result = await runInProcess([
			"review",
			report,
			"--root",
			root,
			"--json",
			"--decisions-dry-run",
			"--design-review-dry-run",
			"--design-review-unflagged",
			"--allow-provider-data-collection",
		]);
		const parsed = JSON.parse(result.out);
		expect(parsed.jev.state).toBe("dry-run");
		expect(parsed.haiku.state).toBe("dry-run");
	});

	test("exits 1 for an unreadable report, an unknown provider, and conflicting formats", async () => {
		const { root, report } = await savedReport("aposd:\n  enabled: true\n");
		const missing = await runInProcess(["review", join(root, "nope.json")]);
		expect(missing.code).toBe(1);
		const provider = await runInProcess([
			"review",
			report,
			"--design-review-dry-run",
			"--design-review-provider",
			"gpt",
		]);
		expect(provider.code).toBe(1);
		expect(provider.err).toContain("--design-review-provider must be openrouter or claude-cli");
		const both = await runInProcess(["review", report, "--json", "--md"]);
		expect(both.code).toBe(1);
	});
});
