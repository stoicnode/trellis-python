# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

While pre-1.0, breaking changes go in MINOR and additive changes go in PATCH.

## [Unreleased]

### Fixed
- APOSD `pass-through-variable` fixes after review of the converting-layer rule: a chain below a layer that converts the value is reported again, starting at the first layer under it; a result counts as worked with only when the name is read after the binding that made it (an earlier loop variable of the same name no longer counts, a loop carrying the binding round does); `return [value]`, `{value}` and `{"k": value}` hand the value back like a tuple does. Findings can change with `aposd.enabled`.
- A non-literal `import(expr)` is now unresolvable-by-design evidence: still a located `graph.unresolved-import` finding, but it no longer marks the dependency graph or cycle metrics incomplete or withholds the cycle score (trellis-42ad). Graph policy 1.6.0, scoring 0.10.0-provisional; older baselines need a fresh comparison.
- Workspace packages whose declared entry names absent build output now fall back deterministically to source (tsconfig `outDir`/`rootDir`, then `dist/`/`lib/`/... to `src/`) only when the entry was selected but its output is absent; null exclusions and condition mismatches stay unresolved, recording `sourceFallback` evidence (trellis-a98b).
- coverage-budget and file-size-budget safeguards follow CI command, package script, then local script file and report `structurally-wired` when that file names the budget (trellis-b412).
- Native duplication token stream is `token-stream: v2`: JSDoc and empty `SyntaxList` nodes no longer enter the stream; pre-v2 artifacts compare as noncomparable (trellis-57aa).
- Provider tests use a private scratch root; `trellis report --repo` test seeds two repos and asserts real narrowing (trellis-3dfe, trellis-87d9).
- The auto-merge workflow now uses the built-in `GITHUB_TOKEN` instead of a GitHub App token; "Allow auto-merge" must be enabled in repo settings and `main` must require the `ci` check (the job refuses to arm otherwise); auto-merged commits do not trigger CI, Publish or Sync labels on main, so `ci.yml` gained `workflow_dispatch` (trellis-0ee4).
- `package.json` `bin` and `repository.url` are npm-canonical so `npm publish` no longer cleans them; package smoke guards bin path and shebang (trellis-689e).
- The Claude CLI provider's environment allow-list now includes `USER` and `LOGNAME`; without them the CLI cannot find its macOS Keychain login and every call failed as `auth`.

### Changed
- APOSD `pass-through-variable` no longer flags a chain through a layer that converts the parameter and works with the result. With `aposd.enabled`, findings change (the calibration corpus loses 6 flags and gains 2) and the analysis identity gains `pass-through-variable: v2`, so older reports compare as noncomparable. Held-out numbers for this rule are no longer independent.
- Added a native audit memory profile with retention proposals in `docs/research/native-audit-memory.md` (trellis-92b4). No behavior change.
- Migrated to js-yaml 5.6 through a shared `parseYaml` helper (empty documents stay `undefined`); YAML uses the 1.2 core schema plus `<<` merge keys (timestamps load as strings; `!!binary`/`!!omap` are no longer accepted) (trellis-06cd).
- Added `docs/research/typescript-7-migration.md`; runtime `typescript` stays pinned at 6.0.3 (trellis-ea21).

### Added

- Commit categoriser rule gaps closed after the first ActRef diff-read (research only): commented-out code is a removal; a renamed callee no longer hides a pass-through finding (matched by structure); added behaviour is not depth (shallow-module needs a shrunk interface or absorbed additions, density needs fewer handlers); deleted handler functions need rewired callers or an absorbing file. `--actref-only` skips the survival repositories, the ActRef reader accepts the real CSV (`sha, refactoring_type, url, match_type`, TP/FN labels only) and the report counts skipped ActRef commits by reason.

- Commit categoriser (research only, `scripts/aposd-commit-fix.ts`): labels one commit by the APOSD design problem it fixed (WHY) beside a cheap WHAT label, from trellis facts at parent and child with the design-fix guards; mines survival-repo commits or reads an ActRef-style file; ambiguous commits become model packets, no model is called. See `docs/research/aposd-evaluation/commit-fix-design.md`. Review follow-up: a vanished finding counts as fixed only when its callers were rewired or another file absorbed its body (deleting code is not fixing it); arms are keyword, matched control and a coverage-only structural arm, compared with Fisher's exact test; same-file Inline Class, keyed Remove Parameter and size-cap handling fixed.
- Survival test (research only): a second, directed outcome `design-fixed` beside gone-or-changed.
  A deterministic categoriser (`src/research/design-fix.ts`) labels each unit fixed, worsened,
  unrelated-change, removed, unchanged or ambiguous from its own APOSD rule metric, with one fixed
  margin applied to flagged cases and controls alike; ambiguous units are written as yes/no model
  packets (`--packets`), and no model is called. See `docs/research/aposd-evaluation/design-fix.md`.
  Review follow-up: the triage band no longer enters the verdict; `fixed` is guarded against
  rename plus move, file splits, reformatting and one-handler changes; the report adds a
  baseline-matched sensitivity row, a directional net row, a regression-to-the-mean caveat and a
  generated interpretation sentence; the survival script gains `--tips` and `--tips-out`.
- `trellis review --design-review-cache <dir>` (alias `--haiku-cache`): caches finished,
  quote-verified design-review requests by a hash of provider, model, rubric and masked request;
  refusals and failures are never stored. `--jev-cache` and `--haiku-cache` now reject a path that
  is a file.
- `trellis review --design-review-provider openrouter|claude-cli` (alias `--haiku-provider`):
  `claude-cli` runs the design review through `claude -p --model haiku` on your Claude Code login
  (no key; source goes to Anthropic; a Console/API-billed login is billed and the $0.05 cap
  applies to the reported `total_cost_usd`). Runs with `--safe-mode --no-session-persistence`,
  an env allow-list, envelope-based error classification, usage-limit and login failures fatal for
  the stage, and a 20-minute stage budget (`--design-review-time-budget`). The isolated CLI runner
  moved to `src/review/claude-cli.ts`; the research harness and the gold CLI juror share it.

### Changed

- The Jev `aposd.pass-through-variable` question now names the parameter being judged (only when it
  occurs as a word in the first excerpt; not yet re-evaluated against Liquid); the Jev
  rubric is `trellis-aposd-jev-v5` (all v4 cache entries miss).
- APOSD `aposd.shallow-module` and `aposd.exception-density` now triage
  deterministically before any model: a unit is exempt (no finding), a strict
  `flag`, or `needs-model` (a narrow ambiguous band routed to `ask-jev`).
  Findings carry `facts.triage`, `triageBands`, a fact table, `triagePriority`
  and `packetSpans`. Finding counts change for anyone with `aposd.enabled`: exempt
  modules disappear and routed ones appear; the `aposd.shallow-modules.*` and
  `aposd.exception-dense-modules.*` metrics count flags only, new
  `aposd.shallow-module-candidates.*` and `aposd.exception-density-candidates.*`
  count every finding (production only; test sources are never triaged).
  A custom `review.rules` entry on these kinds with `when: []` now also matches
  every candidate; add a `triage` condition to keep one band.
  `review.maxDecisionPackets` (default 12) caps the model requests of the two
  triaged kinds per review run (truncated and cached packets do not count; other
  kinds are uncapped), and the review line reports `not asked (cap)` and
  `not sent (too large)`. Triaged packets send chosen spans and a neutral
  preamble of computed counts; the Jev rubric is `trellis-aposd-jev-v4`. See
  `docs/aposd-review.md`.

- APOSD `aposd.shallow-module` replaces the SLOC-over-interface ratio with one
  rule, S1 pass-through class: at least 3 pass-through methods, 75% of the
  public methods, hidden decisions at most 1/3 per method. Every finding is
  advisory: `facts.confidence` is always `advisory` and `rules`/`witnesses` stay
  as data. On real production code a blind three-model jury judged 0 of 8
  shallow-module flags and 2 of 9 exception-density flags real (wrong flags
  included sqlalchemy `scoped_session` proxies, click `_termui_impl` and
  dateutil `tz.py`), so no rule ships as strong; `PROMOTION_BAR` records the
  bar (at least 70% jury precision on at least 30 real flags). Mirrors are now
  argument defaulting plus one same-named call (no other call, `with`, `raise`
  or attribute write; `super()` mirrors are the call alone) and their defaulting
  branches count as hidden decisions; a property counts once in the interface;
  accessor pairs need 3 distinct attributes; test sources, class-decorated
  classes, `__getattr__` classes, static-method namespaces and delegates that
  are properties or methods are skipped. Removed `depthMaxRatio`,
  `depthMinMethods` and the draft S2 rule. `aposd.exception-density` applies
  R1 blanket concealment, R2/R2w avoidable handlers (sub-rules W1a at least 4
  repeated defaults in one function, W1b, W2, counted separately in facts), R3
  translation fan-out (strictly more raised classes than caught types) and R4
  log-and-rethrow chain (two calls among the functions, resolved from call
  expressions); logging is matched by a `log`/`logger`/`logging` word of the
  receiver. `aposd.exception-density` joins `aposd.shallow-module` in the kinds
  `policy.failOnNew` rejects. New facts: `ClassFact.decorators`/
  `attributeOrigins`, `CallableFact.refs`/`calls`/`decisions`/`mirror`,
  `AccessorFact.viaProperty`/`held` and kind `proxy`, handler
  `logStatements`/`nonLogCalls`/`usesBound`/`outcomeKey`/`maskedKey`/
  `raisedName`/`bareReraise`, `TryFact.wholeFunction` and `SuppressFact`;
  removed `silentBroadHandlers`. On the devised corpus: shallow-module 6/17
  positives flagged (S1; was 17/17 with the draft S2 and looser mirrors),
  exception density 11/15 (unchanged), no false positives.

- APOSD pass-through methods no longer flag three forwarding roles
  (`slot-implementation`, `private-class-factory`, `container-operation`);
  `aposd.pass-through-class` still counts every forwarder. The finding
  `exemptions` fact string now lists those roles. Class facts gained
  `ClassFact.containerAttributes` and `ClassFact.metaclass`; `ClassFact.bases`
  no longer contains keyword arguments. Measured on the calibration corpus:
  production 514 to 494 flags (-20), test 16 to 13 (-3).
- APOSD exception-density (kind id `aposd.exception-density` unchanged) now
  means silent broad handlers. Removed facts/thresholds `minTries` and
  `minTriesPer100Sloc`; added `silentBroadHandlers`, `minSilentBroadHandlers`
  and `members`. Pass-through variables keep reporting the shortest chain but
  also flag a root whose deepest single pass site needs at least
  `passThroughDeepIntermediates: 4` intermediates (fact `chainSelection`:
  `shortest` or `deepest-site`). Handler facts gained `HandlerFact.reraises`;
  repeated-handler delegation ignores logger-named receivers and requires the
  bound exception as an argument, and handler call counts ignore nested scopes.

### Added

- Research-only APOSD violation injectors (`src/research/violation-injectors.ts`) and
  `scripts/aposd-injection-recall.ts`: per-kind detector self-check pass rate (by construction at
  thresholds, not recall) over distinct injected sites with Wilson intervals; symlink-safe copies,
  canary-verified tests, and a non-zero exit on missed, invalid or baseline-failed trials.
  Synthetic data is never for precision or thresholds
  (`docs/research/aposd-evaluation/injection.md`).
- Added the opt-in `trellis.aposd` native analysis (`aposd: {enabled: true}` in
  `trellis.yaml`): deterministic, unscored Python findings for pass-through
  methods and classes, trivial accessors, shallow-module candidates, exception
  density, repeated handlers and pass-through variables. No model, no Git;
  absent from reports unless enabled. See `docs/aposd-review.md`.
- Added opt-in `aposd.history` evidence: clone-group co-change, co-change
  without an import, change amplification and per-file commit share from a
  read-only `git log`; reported as unavailable or incomplete without Git.

- Added `trellis review <report.json> [--base <ref>]` (and SDK `review()`): a
  declarative `review.rules` table (dismiss, non-blocking, blocking, ask-jev,
  ask-agent; blocking rules require a cost), a change gate and an exemption
  ledger. The bundled table blocks nothing; the missing design note on a gated
  change is the only default blocker, and configured blocking rules apply only
  to files the change touches. Exit 2 when blocking. Separate from `trellis audit`.
- Added `trellis review --ruff`: unscored Ruff evidence (naming, annotations,
  missing docstrings, return annotations, commented-out code; test files skipped) for the changed or reported Python files. The
  binary is found on PATH, its version must be a supported series (0.16 or 0.17), and it
  runs isolated (`--isolated`, empty environment). Missing or mismatched Ruff is
  `unavailable`, never an error and never an exit-code input.
- Added `trellis review --jev` / `--jev-dry-run` / `--jev-cache`: opt-in advisory
  Liquid AI (`liquid/d1.3-ultra`, OpenRouter Decisions API) verdicts on `ask-jev` findings from bounded source
  excerpts, with a dead band and a packet-hash cache. Never blocks or changes an
  outcome. SPEC §1 amended for the opt-in review surface.
- Added `trellis review --haiku` / `--haiku-dry-run`: opt-in advisory flash-tier
  (`z-ai/glm-5.3-flash` via OpenRouter, `OPENROUTER_API_KEY`) findings. Each `ask-agent` co-change pair is sent in one request
  to look for information leakage; modules with findings get a sweep (leakage, temporal
  decomposition, special-general mixture, design it twice). Masked file names, structured
  output, quotes verified (12+ characters, found exactly once), 60k input-token cap, one bounded
  refill. Never blocks.
- Changed the model stages to OpenRouter: `--jev` uses `liquid/d1.3-ultra`, `--haiku` uses
  `z-ai/glm-5.3-flash`, both with `OPENROUTER_API_KEY` and `provider.data_collection: "deny"`
  (lifted by `--allow-provider-data-collection`). Provider-neutral flags `--decisions*` and
  `--design-review*` are added; `--jev*` and `--haiku*` remain as aliases. Error messages from
  OpenRouter are surfaced, and the Decisions client retries 5xx.
- Added `trellis review --design-review-unflagged`: the design review also sweeps up to 2 of the
  largest production Python modules that have no finding. Review output now shows each model
  stage's reported cost and elapsed time, and the design review stops sending past a $0.05
  reported-spend cap. `GLM` requests set `reasoning.effort: low`.
- Changed the exemption ledger: a commit whose message has a `## Design note`
  ends the exempt run, so a module forced into review can be cleared. Reports
  without a commit identity no longer warn.
- Changed `aposd.clone-co-change` owner keys to `clone:<paths>:<tokens>#N`, which
  survive line shifts.

- Added an isolated, read-only formula research harness for SCC cycle burden,
  complexity severity, smoother density response, independent executable
  clones and runtime/type-only edge treatment. Its pinned 16-scope artifact
  reports exact contributions, rank reversals, language/size slices,
  saturation and resource cost. Production scoring remains unchanged pending
  independent utility validation.

- Audit summaries now place absolute burden beside density, name saturated
  score terms and graph observation limits, and separate excessive
  documentation warnings from structural hotspots. Comparable JSON,
  terminal and Markdown diffs expose exact dimension point changes, density
  denominator changes, persistent-finding severity changes and selected
  source-snapshot status. An unchanged integer index no longer hides raw
  movement in the human summaries.
- Native advisory executable-scope analysis now locates decisions in module
  and class initialization and control nesting from depth 3, including
  functions below the scored hotspot threshold. Definition-time expressions
  belong to the enclosing unit; nested function bodies remain separate.
  Stable named owners support line-shift comparison. No new metric affects
  the current score.
- Native duplication now emits a separate, unscored candidate view of
  independent executable copies. Per-token syntax roles distinguish executable
  logic, import/export lists, type declarations, literal data and mixed spans.
  Clone findings retain raw matches and add independent member indexes and
  context; candidate metrics use the same eligible-line population for their
  numerator and denominator. Stricter postfilters report original literal
  kind, identifier/literal equality, exact data text and statement-boundary
  agreement. A candidate-only resource stop leaves raw clones and scoring
  intact and marks candidate metrics incomplete.
- Native advisory analysis now flags Python module/class/function docstrings and
  attached TypeScript/TSX JSDoc blocks exceeding 40 nonblank content lines or
  300 whitespace-separated words. Reports retain original ranges, counts,
  effective thresholds, source set and stable named owners. Strict
  `documentation` configuration can disable the detector or set positive
  integer thresholds; `policy.failOnNew` can opt into a baseline gate.
  Documentation findings never affect the index. Comparisons with changed
  detector settings omit documentation deltas while retaining comparable
  scored results.

### Changed

- Tightened three `aposd.*` detectors against the labelled evaluation set:
  `aposd.pass-through-class` now requires 3 or more forwarders to one
  `self.<attr>` delegate; `aposd.repeated-handler` skips handlers whose body is
  one helper call and groups by caught exception type as well as body;
  `aposd.shallow-module` is an absolute ratio (`B / I <= 1.25`) on standalone,
  unsubclassed classes with 3 or more behaviour methods instead of the lowest
  decile of every audited set. Thresholds changed (`classDelegateForwarders`,
  `depthMaxRatio`, `depthMinMethods`), so `aposd.*` deltas against older
  reports are noncomparable.
- Python first-statement module/class/function docstrings are now excluded
  from executable function mass and clone tokens, covered-line unions and
  density denominators. Physical SLOC remains visible; new
  `complexity.executable-sloc.*` metrics and hotspot `physicalSloc` facts show
  both populations. Runtime multiline strings remain code. Analyzer 0.9.0
  and scoring 0.9.0-provisional require fresh baselines for affected Python
  workspaces; formula weights are unchanged.
- Binding-confirmed Python literal dynamic imports now resolve to discovered
  targets, including literal relative `importlib.import_module` packages and
  supported one-argument absolute `__import__` calls. Graph evidence retains
  deferred/conditional context and separates resolved from unresolved
  recognized Python dynamic calls by source set. Declarative metric budgets
  can gate unresolved observation. Analyzer 0.8.0, graph policy 1.5.0 and
  scoring 0.8.0-provisional require fresh baselines for affected workspaces;
  formula weights are unchanged.
- Confirmed Python `typing.overload` declarations now count as signatures
  attached to one executable implementation; orphan declarations are located
  unscored findings. Rebound decorators and conditional implementations retain
  conservative identities. Analyzer 0.7.0 and scoring 0.7.0-provisional
  require fresh baselines for affected Python workspaces; formula weights are
  unchanged.
- Confirmed Python `typing.TYPE_CHECKING` guards now retain type-only import
  identity across aliases, qualified names, nesting and negation. Rebound or
  shadowed names remain runtime/unknown. Analyzer 0.6.0, graph policy 1.4.0
  and scoring 0.6.0-provisional require fresh baselines for affected Python
  workspaces; formula weights are unchanged.
- Scored import cycles now use a production-induced graph. Test-only cycles,
  imports and parse failures remain visible in workspace evidence without
  diluting or withholding a complete production cycle score. The original
  `import-cycle.*` metrics retain their workspace meaning; new
  `import-cycle.*.production` metrics feed the unchanged formula weights.
  Production imports of test modules are located findings. Analyzer 0.5.0,
  schema 1.5.0 and scoring 0.5.0-provisional require fresh baselines for
  comparison; historical reports remain readable.
- Python audits now score cycles over declared source targets while retaining
  runtime-selected and absent-target imports as located unresolved evidence.
  Parser and resolver repairs plus a 250-million-unit bounded duplicate-work
  ceiling make all 12 pinned Python package scopes score-complete across three
  repeat runs. Scoring 0.4.0-provisional requires a fresh baseline; formula
  weights and clone thresholds are unchanged. See
  `docs/python-score-calibration.md`.
- Native audits with incomplete required scoring analysis now withhold the
  numerical sloppiness headline. Complete dimension metrics and contributions
  remain visible, while unknown dimensions are explicit; policies, comparison,
  fleet, and history never invent a score delta. Schema 1.4.0 and scoring
  0.3.0-provisional retain readable historical artifacts and migrate stored
  partial headlines to `NULL` (trellis-stage5).
- Added the opt-in, read-only open-source benchmark acceptance harness. It
  verifies pinned prepared checkouts, runs every full and focused scope three
  times in fresh processes, fingerprints deterministic measurement payloads,
  and records runtime, RSS, completeness, unresolved-edge reasons, and
  source-located hotspot/clone evidence. The 2026-09-22 record leaves
  provisional scoring weights unchanged (trellis-stage6).
- Changed three more `aposd.*` detectors against the labelled evaluation set:
  `aposd.exception-density` now counts broad handlers (bare, `Exception`,
  `BaseException`) that swallow silently (no raise, no call, bound exception
  unused) and flags 3 or more per module instead of a try-rate;
  `aposd.pass-through-variable` measures the shortest resolved chain to a read,
  not the longest; `aposd.repeated-handler` treats a single call on an object
  `self` holds (`self.x.handle(...)`, not logging) as delegation. Thresholds
  changed (`tryMinCount` and `triesPer100Sloc` removed, `silentBroadHandlers`
  added), so `aposd.*` deltas against older reports are noncomparable.

## [0.3.0] — 2026-09-19

### Added

- Native clone findings now include versioned same-file line-overlap facts,
  affected member indexes and shared spans. Terminal and Markdown reports
  flag overlapping matches for review; older reports retain unknown overlap
  status. Cleanup guidance emphasizes responsibility and readability over score
  reduction alone. Clone findings, metrics and scoring stay unchanged (trellis-8a72).
- Native hotspots now carry scoped function identity or an explicit ambiguity
  reason, derived from the shared AST (trellis-3d6b). Analyzer 0.2.2 and schema
  1.2.0 preserve native metrics and scoring. Historical 1.0.0/1.1.0 reports
  remain readable; comparisons across the identity transition require a fresh
  baseline. Scoped matching now preserves unchanged named hotspots after line
  shifts and distinguishes replacements and same-named methods in different
  classes; ambiguous identities retain all new/resolved occurrences (trellis-7cfd).
  Saved-baseline policy, CLI/SDK, fleet and SQLite regressions verify this
  identity milestone without changing native scores (trellis-61d7).
- Combined scoped-hotspot and forty-copy clone acceptance now covers saved
  baselines, policy, CLI/SDK, fleet and SQLite without changing native scores
  on formerly complete inputs (trellis-12c1). Evidence:
  `docs/scoped-identity-duplication-acceptance.md`.
- Added `trellis guide cleanup` and SDK `guide("cleanup")` with one bundled,
  read-only workflow for behavior-preserving cleanup (trellis-b6f9).
- Cross-provider regressions cover unchanged native scores, independent evidence
  compatibility, combined CLI/SDK/fleet behavior and SQLite history.
- Verified dependency-cruiser 18.3.1 support on macOS ARM64, with shared
  JavaScript launchers accepted only under matching paths and verified digests.
- Added a network-denied provider resource harness and current quality-evidence
  setup/migration guidance, including combined Knip acceptance.
- Verified Knip 6.16.1 on macOS ARM64 with oxc-parser 0.133.0, including
  conformance, mixed provider evidence, test-root compatibility and offline
  resource acceptance. Optional providers still never affect native scores.
- **Declarative policy can require provider evidence without changing
  scoring** (trellis-68b9, step 7 of 30 of plan `pl-43c5`, SPEC §16.3): the
  `policy` block of `trellis.yaml` gains `requireEvidence` — a list of
  supported analysis ids (the external provider ids of the supported-provider
  capability table). A required analysis that is unrequested, unavailable,
  unsupported or incomplete fails the policy assessment closed (exit `2`,
  the report still emitted) even when the native score is complete and
  clean; an absent optional provider with no requirement never violates
  policy and never changes the score. Requiring a capability recorded as
  resolving to `unsupported` — the deferred SonarJS decision — yields a
  located violation citing the recorded reason and decision record, never
  a crash or a silent pass; unknown ids fail closed naming the supported
  vocabulary. Metric budgets and `failOnNew` kinds under the reserved
  `provider.` namespace now evaluate over that analysis's carried
  evidence: only a complete analysis's emitted value is budgetable (partial
  evidence never feeds a budget — fewer analyzed files must never pass as a
  smaller value), a missing value fails closed when the analysis is also
  required and is otherwise skipped with the absence stated (never a
  fabricated zero), and new findings are claimed only over step-6
  `comparable` evidence — a changed basis skips the check and absence on a
  side never reads as regression churn. Configuration stays declarative
  data: requirements are pure ids — native `trellis.*` ids, `provider.*`
  evidence ids, and any command string are rejected at config-load time as
  operational errors (exit `1`). Native max-index, regression, budget and
  new-finding semantics are unchanged, and audit, saved comparison and
  fleet consume the one `assessPolicy` (`src/compare/policy.ts` + new
  `policy-evidence.ts`).
- **Knip emits contextual advisory reachability evidence with stable
  ordering** (trellis-8ebc, step 24 of 30 of plan `pl-43c5`, SPEC
  §16.2–§16.5): the `knip` provider's adapter is delivered. A `providers:
  knip: …` request now runs the pinned Knip 6.16.1 — the repository's own
  `check:deps` gate tool, pinned exactly and never a second copy — through
  the controlled process runner over a staged source-only view, under a
  trellis-generated configuration derived from the step-23 reachability
  context: the declared roots as `entry`, the production candidate scope as
  `project`, a generated minimal tsconfig and a generated minimal workspace
  manifest written into owned scratch (never the target's `knip`
  configuration, never the target's manifests), with every runtime registry
  plugin explicitly disabled (the registry's names are derived from the
  pinned artifact itself). Evidence is namespaced `provider.knip.*`, advisory
  and unscored: orphan files, unused exports, unused types and unresolved
  imports are reported as distinct candidate kinds with the tool's own
  positions and stable path/symbol ordering (repeat runs normalize
  byte-identically); declared public surfaces exempt their own candidates
  as visible `public-surface` evidence — a barrel stays a distinct surface
  from the implementation it exposes; and the recorded contextual
  assumptions (omitted entries, unverified dependency context, disabled
  plugin discovery) ride the evidence, since candidates are never confirmed
  dead code and zero candidates never proves overall quality. Coverage is
  checked per run through a pinned exit-code protocol (the findings exit
  code is neutralized and configuration hints are errors): an empty or
  partial pass — a submitted pattern matching no staged file, staging gaps,
  suspect or malformed reports, exhausted limits — is located `incomplete`
  evidence, never a clean pass. The adapter resolves and records the
  `oxc-parser` version the tool finds locally, is registered in the
  step-15 execution plan and the supported-provider capability table
  (the gated set is now SonarJS only), and the CLI's `--provider knip`
  stays a bare-id flag whose richer request lives in the declarative
  block.
- **Reachability configuration records entries, public API and test
  participation** (trellis-5da5, step 23 of 30 of plan `pl-43c5`,
  SPEC §16.1/§16.4): a `knip` request in the `providers` block now
  carries a declarative reachability context — inline data only, never
  an executable `knip` config and never an entry guess. Three keys:
  `entries` (explicit application/script entry files — reachability
  roots), `public` (exported public surfaces, optionally narrowed to one
  named export) and `tests` (whether the measured test files participate
  as reachability roots; default `excluded`). Plugin vocabulary is not
  declarable at all — framework/tool plugin discovery is disabled
  outright, and any future plugin support requires a separately declared
  trust boundary. The pure compilation and context preparation
  (`src/providers/knip/`) resolve the declaration against the audit's
  measured production/test classification: test participation and
  declared test entries supply reachability evidence while staying
  classified test — never scored as production, never diluting a
  production denominator — and a barrel re-export stays a distinct
  surface from the implementation it exposes. Omitted entries,
  unresolvable declarations and missing dependency context become
  recorded contextual assumptions: undefined reachability, never
  confirmed dead code. The normalized configuration digest rides the
  §16.2 provider options through the existing step-6 compatibility seam,
  so a changed declared context is a changed measurement — noncomparable
  evidence, never candidate churn. No adapter yet: requests still
  resolve to located `unsupported` evidence until trellis-8ebc delivers.
- **dependency-cruiser supplies coverage-checked architecture evidence**
  (trellis-adbf, step 22 of 30 of plan `pl-43c5`, SPEC §16.2–§16.5): a
  `dependency-cruiser` request now runs the pinned tool over a staged source
  view through the delivered boundaries — pinned-tool resolution
  (`dependency-cruiser@18.3.1`, a pure-JavaScript distribution recorded in the
  supported-tool manifest with real digests; the launcher runs under
  trellis's own runtime through the controlled process runner), a
  **trellis-generated** tool config + minimal tsconfig in owned scratch
  (never a target `.dependency-cruiser` config), the tool's locally resolved
  TypeScript parser version recorded in analysis identity (a missing parser
  produced a successful empty graph in the research record — the adapter
  refuses to run blind), and raw-report validation before any normalization.
  **Coverage is the point**: a successful empty or partial graph is
  `incomplete` with the missing files named — never a clean pass with zero
  violations — and builtin/external/unresolved-local stub nodes are
  preserved separately from production nodes. Runtime and type-only edge
  flavors stay distinct (separate cycle rules, `dependencyTypes` filters in
  the generated rules, `type-only` recorded per finding), `allowed` boundaries
  apply as explicit exceptions recorded as visible evidence (the tool's own
  `allowed` whitelist has different semantics), and unresolved checks scope
  to local specifiers — externals stay stub evidence. Evidence is namespaced
  (`provider.dependency-cruiser.*`), advisory and unscored: native graph
  analysis and scoring are untouched, and the report carries only the added
  evidence entry. Conformance and failure-regression suites cover the
  boundary/cycle/unresolved/allowed-import controls, repeat determinism,
  empty-graph and limit failures; the capability table records the adapter
  as delivered (requests resolve per run).
- **Architecture policies describe a bounded declarative dependency-rule
  subset** (trellis-89be, step 21 of 30 of plan `pl-43c5`, SPEC §16.1/§16.4):
  a `dependency-cruiser` request in the `providers` block now carries
  `rules` — inline data only, never an executable `.dependency-cruiser`
  config. Three closed rule kinds: `boundary` (explicit start-anchored
  from/to scope selectors, `forbidden` or `allowed` as an explicit
  exception, over declared runtime/type-only edge kinds), `cycle` (per
  edge kind, keeping type-only and runtime cycle policies distinct) and
  `unresolved`. Unknown kinds/keys, duplicate names or semantics,
  contradictory allowed+forbidden pairs, and unanchored/absolute/
  traversal/uncompileable/over-length patterns are rejected at
  config-load time; rule count and pattern/name lengths are capped
  (bounded evaluation). An absent rules block declares no architecture
  claims — zero rules is never coherence, and nothing is inferred from
  directory names. The pure compilation
  (`src/providers/dependency-cruiser/policy.ts`) normalizes rules into a
  canonical form with a sha-256 digest that rides the §16.2 provider
  options — the existing step-6 compatibility seam — so a changed declared
  architecture is a changed measurement (noncomparable evidence), never
  silently reported as code churn. No adapter yet: requests still resolve
  to located `unsupported` evidence until trellis-adbf delivers.
- **Typed analysis results carry provider provenance and observed coverage**
  (trellis-90d6, step 2 of 30 of plan `pl-43c5`, SPEC §16): new focused
  contracts under `src/contract/` type what a provider analysis is before any
  integration exists — provider identity (id, pinned tool/adapter versions,
  mode, normalized relevant options with machine paths, timestamps and
  durations structurally excluded as execution-only metadata), analysis
  identity (source selection with content fingerprints, parser identity,
  trellis-owned options) with a canonical `measurementIdentity`, observed
  coverage (intended vs. actually analyzed files, diagnostics, unsupported
  context), the five §16.2 states enforced as a structural state matrix where
  empty successful output can never claim `complete`, namespaced external
  evidence ids (`provider.<id>.…`, never colliding with native metrics or
  finding kinds), pair/group clone evidence kept distinct with `near` matches
  pair-only, and a minimum `analysisResultSchema` shared by native and
  external producers. `src/analysis/` adds the internal interfaces that let
  producers carry typed graph/clone products in-process beyond the serialized
  minimum. Contracts only: no report, registry, execution or scoring change;
  native analysis stays the default and authoritative.
- **Offline public-path regression**: real CLI, SDK, and fleet audits run in
  an isolated child with no inherited credentials or executable tools,
  forbidden subprocess/fetch boundaries, and throwing executable target
  configuration. Measurement payloads agree and recursive file snapshots
  prove the workspace and surrounding scratch directory remain unchanged.

### Changed

- Analyzer **0.3.0**: the analyzer version follows the package version, and
  comparisons fail closed across analyzer versions. Reports saved by 0.2.3 or
  earlier remain readable; comparing against them requires a fresh baseline.
  Schema 1.2.0 and scoring 0.2.0-provisional are unchanged.
- Analyzer **0.2.3** promotes the parity-validated SA-IS/LCP native duplication
  engine (trellis-e55c). Forty-copy, pinned Hono and Zod duplication now complete
  within frozen work/time/RSS bounds. Token normalization, 100-token/3-line
  thresholds, group/line semantics, schema 1.2.0 and the scoring formula remain
  unchanged. `maxMatchWork` now explicitly counts whole-pipeline work (v2);
  exhaustion is located and unmeasured, never fabricated zero debt. The old
  quadratic engine exists only in test references. Historical artifacts remain
  readable; analyzer/resource transitions require a fresh baseline. No provider
  promotion, runtime dependency, model, network or default write is introduced.
- **Comparisons evaluate compatibility per measurement and scoring basis**
  (trellis-bd0c, step 6 of 30 of plan `pl-43c5`, SPEC §16.6): `src/compare/`
  splits the single whole-report comparability gate into two independent
  bases. The **scored basis** (`compatibility.ts`, new) keeps the established
  fail-closed rules — analyzer/scoring versions, scored metric catalogs
  (pre-provider 1.0.0 artifacts still read with every metric as a score
  input), supplied configurations — and adds per-measurement checks over the
  recorded analysis identity: a scored analysis whose pinned tool/adapter,
  parser, or normalized options changed is a `scored-measurement`
  incompatibility, and a changed declared scored-analysis set is a
  `scoring-basis` one. The **evidence basis** (`evidence.ts`, new) compares
  each carried provider by recorded identity: producer and scope semantics
  gate the evidence diff (changed tool/parser/options/selection is an
  explicit noncomparable dimension with coded reasons — never fictitious
  deltas or new/resolved finding churn), while changed content fingerprints
  are the expected source-revision input, caveated as `input-revision-changed`.
  Absence reads as `unrequested` on its side — never a regression — and
  partial/unavailable evidence is never diffed. Advisory-only changes
  (adding, removing, or upgrading an optional provider) never make two
  otherwise-compatible reports incompatible, and never affect the native
  score comparison or its policies. A 1.0.0 ↔ 1.1.0 artifact pair compares
  the scored basis explicitly (`schema-span` caveat; the pre-provider
  side's evidence reads as unrequested) instead of failing wholesale;
  `metric-set` no longer trips on advisory metric additions (they diff with
  a `null` side). `compare.ts` composes the bases; `diff.ts` (new) holds the
  shared metric/finding diffs; policy assessment consumes only the scored
  basis, so provider evidence incompatibility never trips score-regression
  or new-finding policies.
- **Audit orchestration consumes the registered native analyzers without
  changing native behavior** (trellis-1e66, step 4 of 30 of plan `pl-43c5`,
  SPEC §16): the measure phase now selects and orders analyzers through the
  internal capability registry (trellis-cb51) and folds the selected
  execution list's results generically — `src/audit/audit.ts` runs each
  registered measured analyzer through its step-3 wrapper over the one
  shared parse, feeding the cycle analyzer the exact produced graph run,
  and `src/audit/assemble.ts` takes a generic measured-analyses list
  instead of a hardcoded four-analyzer shape. Progress analyzer events
  derive from the selected execution list (registry order, counts from the
  list). Report shape, metrics, findings, ordering, score, safeguards and
  exit behavior are byte-identical to the pre-refactor baseline — proven by
  payload-equality tests against the pre-refactor pipeline and core/service/
  CLI parity over dirty, non-Git workspaces; no provider is selected,
  started, or reported, and no report field or version changed.
- **Duplication minimum clone size calibrated 50 → 100 normalized tokens**
  (trellis-e924, SPEC §5.3): at 50 tokens the corpus and the trellis
  self-audit were dominated by idiomatic-structure matches (78 of 124
  trellis production groups were 50–74 tokens, saturating the duplication
  dimension); at 100 the surviving groups are true copy-paste. Because
  measurement semantics changed, the analyzer version bumps 0.1.0 →
  0.2.0 (stored 0.1.0 reports correctly fail §3.5 comparability). The
  §7.1 scoring constants are unchanged — the corpus showed them producing
  explainable, monotonic, dilution-resistant behavior — so the scoring
  version stays `0.1.0-provisional`. The §5.3 resource budgets
  (`DEFAULT_DUPLICATION_BUDGET`) were confirmed against the measured
  corpus, not changed. Clone test fixtures grew to 105 tokens over 13
  lines at CC 10 so they never leak hotspot findings.

### Fixed

- `audit --out` writes the report only to the requested file, including with
  `--json` or `--md`, without duplicating it on stdout (trellis-ad3e).
- CLI reports drain fully when piped, including policy-failure output (trellis-5b25).
- Existing aliased and relative non-source assets no longer produce unresolved
  graph edges; missing assets remain unresolved (trellis-f6b0). Analyzer 0.2.1.
- Count contributions use a bounded logarithmic curve without finite saturation,
  restoring sensitivity above the former 20/15/5 cutoffs (trellis-831b).
  Scoring 0.2.0-provisional preserves count non-dilution and monotonicity;
  earlier scoring versions are not comparable. Evidence: `docs/count-calibration.md`.
- **Duplication metrics no longer emit a zero denominator** for a scope
  with no code-classified lines (e.g. a repository without test files):
  `duplication.duplicated-lines.<set>` omits the numerator/denominator pair
  there, matching the §6.1 contract (denominators must be positive). The
  audit core's schema validation (trellis-ef85) surfaced the violation.

### Removed

- Simplified the package to the deterministic audit, its reports and opt-in
  history. Removed unused analysis paths and refreshed contributor, CLI and
  architecture guidance (trellis-ddf5, trellis-46db, trellis-57b1).
- **Breaking:** the hidden retirement shims are gone. `trellis rubric` and the
  retired `audit` flags (`--no-cache`, `--no-persist`, `--output`/`--no-output`,
  `--fail-on`, `--min-level`, `--canonical`, `--rubric-dir`, `--rubric-version`)
  now fail as unknown commands/options instead of printing retirement guidance,
  and `trellis report` / SDK `report` no longer show legacy readiness history.
  Existing audit records are preserved.
