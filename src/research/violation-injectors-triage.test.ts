import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePython } from "../python/parser.ts";
import { injectBlanketHandlers, injectTwoMethodFacade } from "./violation-injectors-triage.ts";

const FIXTURES = join(import.meta.dir, "../../corpus/aposd-injection-fixtures");
const STORE = readFileSync(join(FIXTURES, "inventory/inventory/store.py"), "utf8");
const parses = (source: string) => parsePython("m.py", source).diagnostics.length === 0;

describe("injectBlanketHandlers", () => {
	test("wraps two function bodies in a blanket handler and still parses", () => {
		const out = injectBlanketHandlers(STORE, "h1");
		expect(out?.kind).toBe("aposd.exception-density");
		expect(out?.unit).toEqual({ type: "module", name: "module" });
		expect(out?.source.match(/except Exception:\n\s+return None/g)).toHaveLength(2);
		expect(parses(out?.source ?? "")).toBe(true);
	});

	test("is stable per seed and returns null when fewer than two sites exist", () => {
		expect(injectBlanketHandlers(STORE, "h1")?.source).toBe(
			injectBlanketHandlers(STORE, "h1")?.source,
		);
		expect(injectBlanketHandlers("def only():\n    return 1\n", "h1")).toBeNull();
		expect(injectBlanketHandlers("def broken(:\n", "h1")).toBeNull();
	});
});

describe("injectTwoMethodFacade", () => {
	test("appends a facade forwarding exactly two methods of an existing class", () => {
		const out = injectTwoMethodFacade(STORE, "h1");
		expect(out?.kind).toBe("aposd.shallow-module");
		expect(out?.unit).toEqual({ type: "class", name: "InventoryFacade" });
		expect(out?.clean).toEqual({ type: "class", name: "Inventory" });
		const facade = out?.source.slice(out.source.indexOf("class InventoryFacade")) ?? "";
		expect(facade.match(/return self\.\w+\.\w+\(/g)).toHaveLength(2);
		expect(parses(out?.source ?? "")).toBe(true);
	});

	test("returns null when no class has two forwardable methods", () => {
		expect(
			injectTwoMethodFacade("class A:\n    def f(self):\n        return 1\n", "h1"),
		).toBeNull();
	});
});
