# TypeScript 7 migration assessment (trellis-ea21)

Status: research only. Runtime `typescript` stays pinned at **6.0.3**
(`package.json` dependency `"typescript": "6.0.3"`). Probed 2026-12-14 in a
throwaway directory outside the repo (`/tmp/ts7probe`).

## Finding: the compiler API is not gone, it moved and changed shape

TypeScript 7 is the Go-native port of the compiler. The JavaScript package no
longer re-exports the classic in-process `typescript` namespace.

| Version probed | `import ts from "typescript"` | Where the API lives |
| --- | --- | --- |
| 7.0.2 (`latest`) | `lib/version.cjs` only: keys `default`, `version`, `versionMajorMinor`; `ts.createSourceFile` is `undefined` | `typescript/unstable/sync`, `/unstable/async`, `/unstable/fs`, `/unstable/proto`, `/unstable/ast`, `/unstable/ast/{is,factory,utils,scanner,visitor,clone}` |
| 7.1.1-rc (`rc`) | same version-only root | Same surfaces with the `unstable/` prefix dropped: `typescript/sync`, `/async`, `/ast`, `/ast/is`, `/ast/scanner`, `/ast/visitor`, `/fs`, `/wasm`, ... |
| 7.2.0-dev (`next`) | same | `./sync`, `./async`, `./ast`, ... |

What the probe showed:

- `typescript/ast` (7.1.1-rc) exports ~475 symbols: `SyntaxKind`, node
  predicates (`isIfStatement`, ...), `createScanner`, flags, factory and
  visitor helpers. It does **not** export `createSourceFile`,
  `parseSourceFile` or `forEachChild` (all `undefined`).
- `typescript/sync` and `/async` export `API`, `Program`, `Project`,
  `Checker`, `Snapshot`, `Emitter`, `Symbol`, etc. This is a client for the
  native compiler process (msgpack/JSON-RPC over a spawned platform binary
  from `@typescript/typescript-<platform>` optional dependencies), not an
  in-process parser. Source files are obtained from a `Program`/`Project`
  snapshot rather than parsed from a string.
- `@typescript/typescript6` is a published compatibility package that keeps
  the classic 6.0 API (`createSourceFile` is a function there) for tools that
  need it. This is the officially suggested bridge for ecosystem tools.

## trellis TypeScript API usage (grep of `src/` and `scripts/`)

Non-test modules importing `typescript`: `src/syntax/{parse,types,inventory,
sloc,functions,identity,import-sites}.ts`, `src/metrics/{complexity,
duplication,clone-context,clone-semantics,executable-scopes-typescript,
graph-assets,graph-resolve}.ts`, `src/documentation/typescript-docs.ts`,
`src/research/{maintainability-flow,maintainability-clones,slop-signals}.ts`.

By frequency (`ts.<name>` occurrences): `SyntaxKind` (110), `Node` (40),
`SourceFile` (26), `CompilerOptions` (11), `forEachChild` (9), `sys` (7),
many `is*` node guards (`isIfStatement`, `isIdentifier`, `isCallExpression`,
`isStringLiteral`, `isFunctionLike`, `isClassLike`, ...), `ScriptTarget`,
`ScriptKind`, `getModifiers`.

Distinct dependency classes:

1. **In-process string parsing** (`ts.createSourceFile`, `src/syntax/parse.ts`
   is the shared parse layer; all native metrics reuse it). Absent in 7.x
   root and `ast`. This is the blocker.
2. **AST walking** (`forEachChild`, `SyntaxKind`, node guards). Guards and
   `SyntaxKind` exist in `typescript/ast`; the node shape (ranges, flags,
   `getText` / `getStart` style helpers on node objects) differs and has to
   be re-validated.
3. **Module resolution and config** (`ts.sys`, `resolveModuleName`,
   `readConfigFile`, `parseJsonConfigFileContent`, only in
   `src/metrics/graph-resolve.ts`). No in-process equivalent in the root;
   would go through the `sync` API `Project`/config surfaces or custom code.
4. **Version stamping** (`ts.version` in `src/syntax/inventory.ts`, parser
   version recorded in the source-set inventory). 7.x still exports
   `version`, but the string would no longer identify a parser trellis
   controls.

Invariant pressure (SPEC §1, CLAUDE.md): the first audit must run with no
installed project dependencies and no network. A 7.x backend that spawns a
platform-specific native binary delivered through optional dependencies adds a
process boundary and a per-platform install surface to every audit path, and
the `sync` API is documented as still being tuned by the TypeScript team.

## What a migration would require

Analyzer-version review (`ANALYZER_VERSION` currently equals the package
`VERSION`, `src/contract/version.ts`):

- Treat the parser swap as an analyzer behavior change: bump
  `ANALYZER_VERSION` (minor at least) and record the new parser identity in
  inventory provenance (`compilerVersion`).
- Re-derive every parse-dependent identity: function inventory and
  hotspot identity hashes (`src/syntax/identity.ts`), clone fingerprints
  (`src/metrics/clone-*.ts`), SLOC and complexity counting, import-site
  extraction. Any change in node kinds, trivia handling or positions
  silently shifts scores.
- Regenerate and review golden snapshots (`__golden__/`) with an explicit
  "no unintended diff" gate; unchanged fixtures must produce byte-identical
  metrics, otherwise the change is a scoring change (`SCORING_VERSION`) and
  needs SPEC §7 calibration notes.
- Decide the packaging question: bundle both 6.0.x and 7.x, or switch outright;
  keep `scripts/smoke-package.ts` required-dependency list consistent.

Corpus validation (SPEC §14 stage 10, `corpus/`, `docs/corpus-validation.md`):

- Run the fixed corpus (`corpus/manifest.json`, fixtures and external
  entries) under both parsers and diff per-entry metrics, scores and
  hotspot rankings; require zero differences or an explained, bounded delta.
- Re-check the paired-refactor expectations (clone removal, branch growth,
  ...) and runtime/peak-memory budgets; the native process boundary changes
  both.
- Run the dogfood audit (trellis auditing itself) and compare the
  sloppiness index before and after; a regression is a real failure.
- Cover TSX/JSX, `.mts`/`.cts`, decorators, and error-recovery inputs, since
  trellis audits files that do not typecheck.

## Recommendation

**Stay on 6.0.3.** TypeScript 7.0.2 has no in-process `createSourceFile`, the
7.1 RC exposes only an unstable-by-design out-of-process `sync`/`async` client
plus an AST helper package without a parser, and dev tooling that needs the
classic API (typescript-eslint, ts-morph, ts-jest) is explicitly deferring.

Concrete trigger to revisit (all of these):

1. TypeScript 7.1 stable ships with the `typescript/sync` (or `ast`) API
   documented as stable, and a parse-from-string path (a `createSourceFile`
   equivalent usable without a project on disk) is available in-process or
   via a documented synchronous client that does not need network or project
   dependencies.
2. `@typescript/typescript6` or 6.0.x stops receiving fixes needed for newer
   syntax trellis must audit (the lagging parser becomes a correctness
   problem), or the 6.x line is declared end of life.
3. A prototype of `src/syntax/parse.ts` against the new API reproduces the
   corpus and golden outputs exactly (see the validation list above).

Until then, the cheap hedge is to keep all `typescript` imports behind
`src/syntax/` where practical (several metrics modules still import it
directly), so a future swap touches one layer. Dependency bots should be told
to ignore `typescript` majors above 6.

## Sources

- npm `typescript` package metadata and tarball contents, 7.0.2, 7.1.1-rc and
  7.2.0-dev.20261213.1 (probed locally; `exports` map and runtime keys as above):
  <https://www.npmjs.com/package/typescript>
- TypeScript 7.1 iteration plan (stabilize API: Content Mapper, Emit,
  Language Service; beta/RC/stable slipped):
  <https://github.com/microsoft/TypeScript/issues/63703>
- TypeScript 7 has no stable compiler API yet (root export is a version
  module; API under `unstable/*`; typescript-eslint issue closed as not
  planned; `@typescript/typescript6` alias workaround):
  <https://dev.to/gabrielanhaia/typescript-7-has-no-stable-compiler-api-yet-thats-why-typescript-eslint-wont-install-4pa>
- TypeScript 7.1 release-date and new-API summary (RC Dec 4 2026, stable
  expected ~mid/late December, API entry points, ergonomics still being
  adjusted):
  <https://devopen.io/typescript-7-1-release-date/>
- Downstream reports with the same blocker:
  <https://github.com/nrwl/nx/issues/36104>,
  <https://github.com/tecruz/anvil/issues/162>,
  <https://github.com/azmeenafandi/brl-subagent/issues/256>
