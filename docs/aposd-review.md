# Deterministic APOSD design review (Python, opt-in)

`trellis.aposd` is a native, advisory analysis of design signals from John
Ousterhout's *A Philosophy of Software Design*. It reads the one shared
Lezer parse of `.py` files and emits located `aposd.*` findings and metrics.
It uses no model, no Git, no network and no installed project dependency, never
changes the sloppiness index, and never runs unless you enable it:

```yaml
# trellis.yaml
aposd:
  enabled: true
```

When it is off (the default) the report is byte-identical to one produced
before this analysis existed: no analysis entry, metric or finding appears.
TypeScript files are not analyzed yet. Model-based judgment (Jev, Haiku) is a
later, separate `trellis review` surface and never part of `trellis audit`.

## Findings

| Kind | Signal | Starting threshold |
| --- | --- | --- |
| `aposd.pass-through-method` | A function whose body is one call that forwards every parameter unchanged and in order. Skipped: dunders, `cls(...)` constructor calls, methods marked `@override` or `@abstractmethod`, closures (nested functions such as decorator wrappers), decorated callables (other than `staticmethod`, `classmethod`, `property`, `override`, `abstractmethod`), builtin targets, renamed or swapped keyword arguments, and zero-parameter calls other than to a `self.<attr>` delegate; an override, by name and evidence, of a stub (abstract) method whose nearest workspace ancestor definer (any uniquely resolved transitive ancestor) declares only stubs, when the body calls a bare function or constructor (`@overload` signatures are ignored); a module-level factory for a top-level `_private` class of the same file; and a differently named method that calls a `list`/`dict`/`set`/`deque` method on one private `self._attr` the class assigns a list/dict/set literal, comprehension or container constructor (or on `self.__dict__`). | one call, all parameters forwarded once |
| `aposd.pass-through-class` | A class that forwards public methods unchanged to one `self.<attr>` delegate. Forwarding to its own methods or to plain functions never counts. | 3 or more forwarders to the same `self.<attr>` delegate |
| `aposd.trivial-accessors` | `@property` getters returning `self._x` paired with setters that only assign it. | 3 or more pairs |
| `aposd.shallow-module` | Interface cost `I` (public callables + required parameters + half of optional parameters + public attributes + distinct raised exception types) against executable lines `B` behind it. An absolute test on standalone classes; never a verdict. | `I` at least 8 and `B / I` at most 1.25, for a class with at least 3 public behaviour methods (not dunders, stubs or property-like), whose bases are only `object`/`Generic[...]`, and that no workspace class names as a base. No ranking and no minimum population. Modules, data-only classes, abstract interfaces (`ABC`/`Protocol` bases, or a workspace base that is one), `Enum`/`NamedTuple`/`TypedDict` classes and units whose public callables are half or more stubs never qualify; it is advisory and rejected in `policy.failOnNew` |
| `aposd.exception-density` | Broad `except` handlers (bare, `Exception`, `BaseException`, alone or in a tuple) in one module that swallow silently: no `raise`, no call, bound exception unused. Narrow handlers, translation (`raise Other(...) from e`), cleanup-and-re-raise and handlers that call anything never count. `contextlib.suppress` is not detected. Value-returning fallbacks (`return False`) count as silent. | 3 or more such handlers |
| `aposd.repeated-handler` | The same normalized `except` body behind the same caught exception type in several functions of one file. Trivial bodies (a bare `pass`/`raise`) and handlers whose whole body is one call to a helper (handling already aggregated) are ignored, as are handlers that delegate to a helper on an object `self` holds (`self.x.handle(e)`, which must be passed the bound exception, so `self.conn.close()` does not count); logging calls and receivers whose last segment contains `log` are not helpers. | 3 or more functions |
| `aposd.pass-through-variable` | A parameter that is only handed to another call as an argument, through the shortest chain of resolved calls before something reads it. A function that also hands the parameter straight to something that reads it is not a pass-through. | 2 or more intermediate functions |

Metrics (`aposd.*` per `production` and `test`) count each finding kind, depth
units, custom exception classes and those never named in an `except` clause,
and chains left unconfirmed. Comparison drops `aposd.*` deltas (and `new-findings` policy fails as baseline-incompatible) when the review was enabled or its thresholds changed between the two reports, and otherwise matches findings by owner (for example
`class:A/function:f`), not by line, so unrelated edits do not turn into new
findings.

## Limits

- A protocol implementation that forwards to a bare function name is exempt, but one that calls `module.function(...)` stays flagged as a pass-through method, so the import style (`from m import f` versus `import m`) changes the result; the labelled evidence is split.

- Every threshold is an uncalibrated starting value from the book, tool
  defaults or judgment (`APOSD_THRESHOLDS`), recorded in the analysis identity.
  A signal stays advisory until independent labels support it.
- Call resolution is by name inside one file (top-level functions and
  `self.method`); a name the calling function binds itself (parameter, loop, assignment, import) never resolves. An unresolved pass at any hop makes the whole chain unconfirmed, and each search is step-bounded. A chain that reaches a call it cannot resolve (an import,
  `*args`, a decorator, `getattr`) is never confirmed; it is counted in
  `aposd.pass-through-variables.unconfirmed.*`.
- Nested scopes (lambdas, comprehensions, inner functions) count as real uses
  of a parameter, so pass-through variables err toward silence.
- Exception-class census is a base-name heuristic (`*Error`, `*Exception`,
  `*Warning`, transitively over local classes).
- Findings record `classBases`, `decorators`, `overridesLocalBase`, `overridesWorkspaceBase` (any base resolved by unique class name across the workspace defines the method), `externalBases` (bases that could not be resolved) and `targetIsLocalClass` as evidence for a later rule table.
- A chain ending in a builtin or library call (`open(path)`) is unconfirmed, not confirmed; treating such a call as the consumer is a follow-up.
- Self-method calls resolve only when no other class in the file defines the same method name.
- The public surface is name-based; `__all__` is not read yet.
## Git history evidence (opt-in)

`aposd.history.enabled: true` (also `windowDays`, default 365, anchored to the
HEAD commit; `maxFilesPerCommit`, default 30; `botAuthors`) lets the audit read
`git log` once, read-only, to add:

- `aposd.clone-co-change`: for each clone group spanning two or more files,
  the commits touching any member file and those touching two or more.
  `shared-rule` needs 3 or more commits and a ratio of 0.5 or more; anything else
  is `undetermined`, never independent. Granularity is the file, not the line
  range, so same-file groups are skipped.
- `aposd.co-change-without-import`: file pairs with 5 or more shared commits and
  30% coupling (code-maat defaults) and no import edge between them.
- `aposd.history.*` metrics: commit count, median source files per commit
  (change amplification) and clone-group verdict counts. Each finding in a
  file also carries its `commitShare` (hotness).

Without Git, on a shallow clone or when disabled, the metrics say so
(`not-applicable`, or `incomplete` with a reason) and the audit still succeeds.
Commits over `maxFiles` and the commit that created a file are not co-change evidence. Git is called with repository-configured programs disabled (`log.showSignature`, `core.fsmonitor`, external diff and textconv). A missing `git` is `unavailable`, not an error. History state is part of the analysis identity, so reports read from a shallow clone and from a full one are not compared. Renames are followed within a commit only, merges and bot authors are ignored,
and the window is not wall-clock based, so a repeated audit of one commit is
byte-stable.

- Git history signals beyond these (line-range co-change, ledger) are a later step.

## `trellis review`

`trellis review <report.json> [--base <ref>] [--config trellis.yaml]` applies the
`review.rules` table (found in `trellis.yaml` at `--root`, or `--config`) to the
report's `aposd.*` findings; the report must carry the aposd analysis. First
matching rule wins and its trail is printed. Outcomes: `dismiss`, `non-blocking`,
`blocking` (requires a `cost`), `ask-jev`, `ask-agent`. The bundled table blocks
nothing: until the thresholds are calibrated, the only default blocker is a
gated change without a `## Design note`. With `--base`, edits up to 5 executable
lines with no public-surface delta are exempt; the exemption ledger gates a
change touching a module that had 10 consecutive exempt commits (or 15% of it
after 3+ commits in a module of 50+ lines). Configured blocking rules apply only
to findings in files a gated diff touches. Exit `2` means something blocks.

`--ruff` adds unscored evidence from Ruff (`N`, `ANN`, `D`, `ERA` rules; target
Ruff configuration is ignored). It never changes an outcome or the exit code.
A commit whose message has a `## Design note` counts as reviewed and resets the
module's exempt streak.

Without `--base`, `--ruff` checks only the Python files that have an `aposd.*` finding in the report; deleted files are skipped.

A design note in the PR body clears the exempt streak only for that review run;
after merging, only a commit message carrying the note clears it, so keep the PR
body in squash-merge messages.

`--jev` (needs `OPENROUTER_API_KEY`) sends packets for `ask-jev` findings (the flagged
code itself, with paths masked as `file-1…` and without the detector's summary) to Liquid AI's `liquid/d1.3-ultra` decision model via OpenRouter and attaches advisory
verdicts: `supports`, `contradicts` or `uncertain`. Verdicts never change an
outcome or the exit code. A packet whose code does not fit (6,000 characters per excerpt, 4 excerpts) is not sent and
reads `uncertain`. One request per packet; failures skip that packet only. Excerpts are read from
the working tree at `--root`, so review the commit the report was audited at. Use `--jev-dry-run` to see exactly what would be sent
and `--jev-cache <dir>` to reuse answers. Source goes to OpenRouter and Liquid AI. This is one of two network uses in `trellis review`.

`--haiku` (needs `OPENROUTER_API_KEY`, the same key as `--jev`) asks `z-ai/glm-5.3-flash` via OpenRouter for advisory design findings.
Each `ask-agent` co-change pair (at most 3) goes in one request with its coupling evidence and
asks whether one decision is encoded in both files; modules with other findings (at most 5) get
a sweep over four categories (information leakage, temporal decomposition, special-general
mixture, design it twice). Files are masked as `file-1`, `file-2`, tests are excluded, and
requests over about 60k input tokens are skipped. Every finding quotes the code, and the quote
must be at least 12 characters and appear exactly once in its file; unverifiable findings are
dropped after one refill and counted. A refused, cut-off or failed request skips only that
request. `--haiku-dry-run` shows what would be sent. Never blocks, never changes the exit
code. Together with `--jev` this is the only network use in `trellis review`; both go through OpenRouter with `data_collection: "deny"` by default, so providers that retain or train on prompts are excluded (a request fails rather than falling back to one); `--allow-provider-data-collection` lifts it. `--design-review-unflagged` also sweeps the 2 largest production modules (40+ non-blank lines, no tests) that have no finding, so a problem no detector covers can still be found (candidates come from the audit's own source discovery, must be tracked by Git (outside a Git repository nothing says which files are local-only, so check `--design-review-dry-run` first), and exclude vendored, generated and test files; a full run sends at most 3 pairs, 5 flagged and 2 unflagged modules); it sends source the rules did not flag, so it is off by default. Each stage line shows its reported cost and elapsed time, and the design review stops after the request that takes its spend past $0.05, using a token-based upper-bound estimate when OpenRouter reports no cost (the remaining requests are listed as skipped). Neutral flag names `--decisions`, `--decisions-dry-run`, `--decisions-cache`, `--design-review` and `--design-review-dry-run` are the documented spellings; `--jev*` and `--haiku*` remain as aliases.
