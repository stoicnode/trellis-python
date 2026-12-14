import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSourceInventory } from "../discovery/index.ts";
import type { ImportSite } from "./graph-imports.ts";
import { createGraphResolver, type GraphResolver } from "./graph-resolve.ts";

let repo: string;

beforeEach(async () => {
	repo = await mkdtemp(join(tmpdir(), "trellis-graph-resolve-"));
});

afterEach(async () => {
	await rm(repo, { recursive: true, force: true });
});

/** Write `content` to `relPath` under the temp repo, creating parent dirs. */
async function put(relPath: string, content: string): Promise<void> {
	const abs = join(repo, relPath);
	await mkdir(join(abs, ".."), { recursive: true });
	await writeFile(abs, content);
}

/** Build the resolver over the current temp repo. */
async function resolver(): Promise<GraphResolver> {
	return createGraphResolver(await discoverSourceInventory(repo));
}

/** A minimal runtime import site for `specifier`. */
function site(specifier: string): ImportSite {
	return {
		kind: "import",
		typeOnly: false,
		specifier,
		range: { start: { line: 1 }, end: { line: 1 } },
	};
}

describe("createGraphResolver unbuilt workspace source fallback", () => {
	beforeEach(async () => {
		await put("package.json", JSON.stringify({ name: "app", workspaces: ["packages/*"] }));
		await put("src/app.ts", "");
	});

	test("maps an absent dist exports entry to src and records the declared entry", async () => {
		await put(
			"packages/core/package.json",
			JSON.stringify({
				name: "@acme/core",
				exports: {
					".": {
						import: "./dist/index.mjs",
						require: "./dist/index.cjs",
						types: "./dist/index.d.ts",
					},
					"./utils": "./dist/utils.js",
				},
			}),
		);
		await put("packages/core/src/index.ts", "");
		await put("packages/core/src/utils.tsx", "");
		const r = await resolver();
		expect(r.resolve("src/app.ts", site("@acme/core"))).toEqual({
			status: "local",
			target: "packages/core/src/index.ts",
			sourceFallback: { declared: "./dist/index.mjs", packagePath: "packages/core" },
		});
		expect(r.resolve("src/app.ts", site("@acme/core/utils"))).toEqual({
			status: "local",
			target: "packages/core/src/utils.tsx",
			sourceFallback: { declared: "./dist/utils.js", packagePath: "packages/core" },
		});
	});

	test("prefers the declared file and records no fallback when it exists", async () => {
		await put(
			"packages/core/package.json",
			JSON.stringify({ name: "@acme/core", exports: "./dist/index.js" }),
		);
		await put("packages/core/dist/index.js", "");
		await put("packages/core/src/index.ts", "");
		const r = await resolver();
		const resolution = r.resolve("src/app.ts", site("@acme/core"));
		expect(resolution).toMatchObject({ target: "packages/core/dist/index.js" });
		expect(resolution).not.toHaveProperty("sourceFallback");
	});

	test("honors tsconfig outDir to rootDir mapping", async () => {
		await put(
			"packages/core/package.json",
			JSON.stringify({ name: "@acme/core", main: "./out/main.js" }),
		);
		await put(
			"packages/core/tsconfig.json",
			JSON.stringify({ compilerOptions: { outDir: "out", rootDir: "lib" } }),
		);
		await put("packages/core/lib/main.ts", "");
		const r = await resolver();
		expect(r.resolve("src/app.ts", site("@acme/core"))).toMatchObject({
			status: "local",
			target: "packages/core/lib/main.ts",
			sourceFallback: { declared: "./out/main.js" },
		});
	});

	test("falls back through main/types fields", async () => {
		await put(
			"packages/plain/package.json",
			JSON.stringify({ name: "@acme/plain", main: "./dist/index.js", types: "./dist/index.d.ts" }),
		);
		await put("packages/plain/src/index.ts", "");
		const r = await resolver();
		expect(r.resolve("src/app.ts", site("@acme/plain"))).toMatchObject({
			status: "local",
			target: "packages/plain/src/index.ts",
		});
	});

	test("keeps encapsulation for unlisted subpaths and unresolved when no source exists", async () => {
		await put(
			"packages/core/package.json",
			JSON.stringify({ name: "@acme/core", exports: { ".": "./dist/index.js" } }),
		);
		await put("packages/core/src/hidden.ts", "");
		const r = await resolver();
		expect(r.resolve("src/app.ts", site("@acme/core/hidden"))).toMatchObject({
			status: "unresolved",
			reason: "exports-encapsulation",
		});
		expect(r.resolve("src/app.ts", site("@acme/core"))).toMatchObject({
			status: "unresolved",
			reason: "no-target",
		});
	});

	test("never falls back through a null exports exclusion or an unmatched condition", async () => {
		await put(
			"packages/core/package.json",
			JSON.stringify({
				name: "@acme/core",
				exports: { "./*": "./dist/*.js", "./internal/*": null, "./b": { browser: "./dist/b.js" } },
			}),
		);
		await put("packages/core/src/internal/x.ts", "");
		await put("packages/core/src/b.ts", "");
		const r = await resolver();
		expect(r.resolve("src/app.ts", site("@acme/core/internal/x"))).toMatchObject({
			status: "unresolved",
		});
		expect(r.resolve("src/app.ts", site("@acme/core/b"))).toMatchObject({ status: "unresolved" });
	});

	test("does not invent src for declared paths that are not build output", async () => {
		await put("packages/raw/package.json", JSON.stringify({ name: "@acme/raw" }));
		await put("packages/raw/src/index.ts", "");
		const r = await resolver();
		expect(r.resolve("src/app.ts", site("@acme/raw"))).toMatchObject({ status: "unresolved" });
	});
});
