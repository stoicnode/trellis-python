import { describe, expect, test } from "bun:test";
import ts from "typescript";
import type { TypeScriptFileSyntax } from "../syntax/index.ts";
import { attachedTypeScriptDocs } from "./typescript-docs.ts";

function docsOf(text: string) {
	const sourceFile = ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest, true);
	return attachedTypeScriptDocs({ sourceFile } as TypeScriptFileSyntax);
}

describe("attached TypeScript docs", () => {
	test("names owners for every documented declaration kind", () => {
		const docs = docsOf(
			[
				"/** class */ export class Box {",
				"  /** field */ size = 1;",
				"  /** method */ open(): void {}",
				"  /** getter */ get label(): string { return ''; }",
				"  /** setter */ set label(v: string) {}",
				"}",
				"/** iface */ interface Shape {}",
				"/** alias */ type Id = string;",
				"/** enum */ enum Mode { A }",
				"/** ns */ namespace Ns {}",
				"/** fn */ function run(): void {}",
				"/** one */ const solo = 1;",
				"/** two */ const a = 1, b = 2;",
			].join("\n"),
		);
		const owners = docs.map((d) => d.ownerKey);
		expect(owners).toContain("ClassDeclaration:Box");
		expect(owners).toContain("ClassDeclaration:Box/PropertyDeclaration:size");
		expect(owners).toContain("ClassDeclaration:Box/MethodDeclaration:open");
		expect(owners).toContain("ClassDeclaration:Box/GetAccessor:label");
		expect(owners).toContain("ClassDeclaration:Box/SetAccessor:label");
		expect(owners).toContain("InterfaceDeclaration:Shape");
		expect(owners).toContain("TypeAliasDeclaration:Id");
		expect(owners).toContain("EnumDeclaration:Mode");
		expect(owners).toContain("ModuleDeclaration:Ns");
		expect(owners).toContain("FunctionDeclaration:run");
		expect(owners).toContain("FirstStatement:solo");
		expect(docs.find((d) => d.raw.includes("two"))?.ownerKey).toBeNull();
		expect(docs.map((d) => d.from)).toEqual([...docs.map((d) => d.from)].sort((x, y) => x - y));
	});
});
