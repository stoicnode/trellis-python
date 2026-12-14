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
| `aposd.shallow-module` | A public top-level class whose methods mostly hand the work to something else. A pass-through method (PT) is a strict forward to `super()`, a stored held attribute, another object or a function not defined in the file (PT1), a mirror (PT2), a `return self.<held>.<attr>` proxy read (PT3), or a getter/setter pair on one attribute (PT4). A mirror is the whole body: optional defaulting of its own parameters (`p = p or d`, or `if p is None: p = d` with no `else`), then one same-named call on `self.<held>` or `super()` whose arguments are plain names, literals or one-level builtin calls on plain names, returned or awaited or bound and returned. It has no other call, `with`, `raise`, loop, `try` or attribute write, and a `super()` mirror is the call alone. A held attribute counts only as plain stored state: not a property or method of the class, and not built in `__init__` (by any assignment) from a class defined in the same file. Decisions `D` are `if`/`elif`, `for`, `while`, conditional expressions, non-default `match` cases and guards, `except` clauses and comprehension `for`/`if` clauses (not `and`/`or`, `try` or `with`), summed over the class and the private module functions and classes its bodies name; mirror defaulting branches stay in the decisions outside the pass-through methods. | Rule `S1`, advisory: at least 3 pass-through methods, at least 75% of the public methods, and decisions outside them at most 1/3 per public method. Public methods are non-dunder, non-stub, and a property is one method (its setter and deleter are not counted again); at least 2 are required. Getter/setter pairs (PT4) count only across at least 3 distinct attributes. A class with any base other than `object`/`Generic[...]`, or a metaclass, counts only `super()` forwards; a record (`@dataclass`, including `pydantic.dataclasses.dataclass`, or attrs) counts only PT1/PT2; a structural conformer of a same-file `Protocol`/ABC counts only same-name forwards. Never qualify: test sources (by the source-set classification, not by name), classes with any non-record class decorator (such as `@create_proxy_methods`) or an `__getattr__`/`__getattribute__`, namespaces of only static and class methods, exception classes (recognised by name: a base ending `Error`/`Exception`/`Warning`, transitively over classes in the audited set), `Enum`/`NamedTuple`/`TypedDict`, abstract interfaces (also by inheritance) and subclassed classes. The finding carries `facts.confidence` (always `advisory`), `rules` and `witnesses`; `decisions` is a fact, not a rule. Advisory and rejected in `policy.failOnNew`. Real code: a blind three-model jury judged 0 of 8 flags real on production code (strong findings on sqlalchemy `scoped_session` proxies, click `_termui_impl` and dateutil `tz.py` were wrong), so no rule is promoted; the bar (`PROMOTION_BAR`) is at least 70% jury precision on at least 30 real flags |
| `aposd.exception-density` | Error handling that multiplies special cases in one module, judged over handlers inside functions (import-time handlers are excluded). A default handler does not raise, never reads the bound exception and makes no call other than logging; a logging call is one on a receiver with a `log`, `logger` or `logging` word segment (`self._logger`, not `catalog`), `warnings` or `traceback`. | All advisory. `R2` avoidable handlers, at least 4 and at least a quarter of all handlers, from sub-rules `W1a` (at least 4 default handlers in one function sharing an outcome, logging and `pass` ignored; all but the first count), `W1b` (non-raising handlers in one function with the same caught type and body after masking literals, all but the first of each group) and `W2` (default handlers of an exception class defined in the module that the function does not raise itself); the witness members carry their sub-rules and the facts `avoidableW1a`/`avoidableW1b`/`avoidableW2` count each. `R2w`, `R2` also counting default handlers that catch only `KeyError`, `IndexError` or the `FileNotFoundError`/`FileExistsError`/`NotADirectoryError`/`IsADirectoryError` family. `R3` translation fan-out, single-statement `raise X(...)` handlers producing at least 3 distinct module-defined classes and strictly more than the distinct caught types, or one caught type mapped to at least 2 of them. `R4` log-and-rethrow chain, at least 3 handlers that only log and bare-`raise` in distinct functions, with at least 2 calls among those functions: a call by bare name to another one (module-level, and not a name the caller binds locally) or a `self.` call to a method of the same class. `R1` blanket concealment, at least 2 functions whose whole body is one `try` with a silent broad handler or one `with suppress(Exception/BaseException)`. Narrow `suppress` is never counted. One finding per module with `facts.confidence` (always `advisory`), `rules`, `witnesses` and sorted `members`. Advisory and rejected in `policy.failOnNew`. Real code: a blind three-model jury judged 2 of 9 flags real on production code; the promotion bar is at least 70% precision on at least 30 real flags |
| `aposd.repeated-handler` | The same normalized `except` body behind the same caught exception type in several functions of one file. Trivial bodies (a bare `pass`/`raise`) and handlers whose whole body is one call to a helper (handling already aggregated) are ignored, as are handlers that delegate to a helper on an object `self` holds (`self.x.handle(e)`, which must be passed the bound exception, so `self.conn.close()` does not count); logging calls and receivers whose last segment contains `log` are not helpers. | 3 or more functions |
| `aposd.pass-through-variable` | A parameter that is only handed to another call as an argument, through the shortest chain of resolved calls before something reads it. A function that also hands the parameter straight to something that reads it is not a pass-through. A function below the start of the chain ends it when it converts the parameter and works with the result: each place it passes it is a plain (non-method) call that takes it first, takes no other parameter of the function, and binds a result the function's own body reads for more than returning or yielding it. Such a layer counts as the read even when the called function cannot be resolved, so a chain that was unconfirmed can become a finding. | 2 or more intermediate functions |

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

### Triage: numbers decide, a model sees only the ambiguous band

`aposd.shallow-module` and `aposd.exception-density` compute everything a number can
decide and route only the unclear middle to a model. Every finding carries
`facts.triage` (`flag` or `needs-model`), `facts.triageBands`, the computed fact table
(`facts.shallowFacts` / `facts.densityFacts`), `facts.triagePriority`, `facts.packetSpans`
(at most 4 line spans) and `facts.packetPartial` (how much of the unit the spans show, or null).
A unit triage exempts emits no finding. No model runs on any `trellis audit` path; the model
stage is `trellis review --jev`.

Shallow modules (per eligible class): exempt when the base class dictates the method set
(`external-base`: not standalone and under 75% `super()` forwards), the class conforms to an
in-file interface without forwarding at least 75% (`interface-conformer`), or it is a record
that forwards nothing (`record`). Flag: S1 as before. Needs-model: M1 thin uniform (3+ public
methods, at least 75% with no decision and at most 3 lines, decisions at most 1/3 per method,
hidden lines no more than interface lines), M2 narrow forwarder (two methods, both forwarded, no
other decision), M3 boilerplate forwarder (at least 75% of public methods call a held object and
no method of the class or private helper, decisions at most 1/3 per method, hidden lines no more
than interface lines). A held object is `self.<stored attribute>` (also through a subscript or a
local alias such as `client = self._client`) or `super()`; imports (`os.path`, `json`), exception
and other constructors, builtins, parameters and calls on a container the class fills are not
held. Anything else is exempt (`no-band`). The hidden-lines bound is fitted to the real-repo
budget. S1 can never coincide with a shallow exemption (a subclass only counts `super()`
forwards), so shallow has no conflict band.

Exception density (per production module): the exemptions are `no-handling`, `import-time-only`
and `declarations-only` (fewer than 6 raise sites outside handlers), and three handler-side ones:
`single-aggregation` (all handlers in one function, none substitutes a default),
`boundary-collapse` (translation to one exception type, every handler re-raises) and
`cleanup-only` (every handler re-raises, no broad suppress). Handler-side exemptions cancel
only the handler bands (N1, N2); the raising bands (N3, N4) are evaluated independently. Flag: a
base rule at its strict size (R2 6+ avoidable handlers and half of all handlers, R2w 8+ and
three quarters, R1 3+ whole-function sites, R3 4+ target classes, R4 4+ handlers and 3+ links);
a strict flag is not exempted. Needs-model: N1 any base rule below strict, N2 near miss (2+
silent broad handlers, a broad `suppress`, or 3+ translating handlers to 2+ types), N3 raising
side (2+ module exception classes raised in 3+ functions, at least half of them), N4 validation
density (6+ raise sites outside handlers, at least 0.2 per line, in at least one function;
`NotImplementedError` and abstract stubs count neither as raise sites nor as lines; unverified),
N5-conflict (a base rule below strict fires while a handler-side exemption also applies: the two
disagree, so a model decides; it replaces N1/N2 for that module). The strict multipliers are
fitted to the devised corpus only. `tryLineShare` counts each line inside a function-level try
once.

The count metrics `aposd.shallow-modules.*` and `aposd.exception-dense-modules.*` count flags
only; `aposd.shallow-module-candidates.production` and
`aposd.exception-density-candidates.production` count every finding, flags and routed (test
sources are never triaged, so there is no `.test` candidate metric). The default rules send
`needs-model` findings to `ask-jev` and keep flags `non-blocking`. Finding counts therefore change
for anyone with `aposd.enabled` (exempt modules no longer appear; routed ones do). A custom
`review.rules` entry for `aposd.exception-density` or `aposd.shallow-module` with `when: []` now
matches every candidate, flags and routed ones alike; add `when: [{fact: triage, op: eq, value:
needs-model}]` (or `flag`) to keep one band.

Triaged kinds send the spans in `facts.packetSpans` with a neutral preamble of computed counts in
the question and no verdict (only counts that are non-zero are stated, plus the counts that
triggered the band). A shallow class goes whole when it fits 6,000 characters, else its header,
`__init__` and the three largest methods that are not forwards ("Showing 3 of N public methods").
For density each span is the try region of the sites that triggered the band (a try statement for
handler bands, the function for raise bands) plus 2 lines of context inside its function, at most
4 functions weighted by the triggering sites ("Showing 4 of N functions"). This departs from "no
detector text": the counts are computed facts, not conclusions, and `preamble: false` (library
option) asks on the code alone, under a different packet id. The rubric version is
`trellis-aposd-jev-v5`.

The `aposd.pass-through-variable` question names the parameter being judged ("Judge only the
parameter named `ctx` of the first function."). The name comes from the finding's `facts.parameter`.
It is kept only when it is a plain identifier (letters, digits, underscore, at most 64 characters)
and occurs as a whole word in the first excerpt; otherwise the generic question is asked. Paths
stay masked as `file-1…`. Naming the flagged parameter is a deliberate departure from "no detector
text in the packet": the name is a detector fact, though it is source text the excerpt already
contains. The v5 wording has not been re-evaluated against Liquid yet; that is to be measured in
the live pass, and until then treat verdicts on this kind as uncalibrated. The name is part of the
packet id, so two parameters of one chain never share a cached answer. v5 changed the question
text, so every v4 cache entry is a miss.

`review.maxDecisionPackets` (default 12) caps the model requests of a review run. It covers only
the two triaged kinds (`clone-co-change`, `pass-through-class` and `pass-through-variable` are
uncapped, as before). Truncated packets (never sent) and cached ones (already answered) do not
count against it. Each kind is ranked by its own `triagePriority` (shallow: thin share times
methods; density: weight of the triggering sites) and the kinds are interleaved, so neither
crowds out the other. Packets over the cap are listed in `skipped` as `not asked`, and the review
line reports `N not asked (cap), M not sent (too large)`; packets too large to send are tallied
apart from the model's own `uncertain`.

Devised-corpus divergences from the design's expectations (the band table is a regression
golden, not a threshold target; `src/research/__golden__/aposd-devised-bands.txt`):
`sm-p13`, `sm-p15` and `sm-p16` are exempt (M3 now needs quiet bodies; p13 averages 0.78
decisions per method, p15 1.0, and p16 calls its private `_record` helper so it does not
delegate), `ed-p02` routes as N1 instead of flagging (its 13 default handlers do not reach the
strict R2 multipliers), `ed-p04` stays exempt as `boundary-collapse` (it raises its three
exception classes from 2 functions, below N3's 3), and `ed-p06` is an accepted miss
(`no-handling`: the problem is in the raising interface, with no handlers or enough raises to
measure). On the 12 pinned real repositories (manifest scopes) triage routes 32 units to a model
(9 shallow: M1 8, M2 1, M3 1 with one unit in two bands; 23 density: N1 7, N2 18, N3 1, N4 0,
N5-conflict 0, again with units in several bands) and flags 1 (R1); the budget is a ceiling of 40,
not a target (`bun scripts/aposd-triage-budget.ts`, not CI).

`--jev` (needs `OPENROUTER_API_KEY`) sends packets for `ask-jev` findings (the flagged
code itself, with paths masked as `file-1…` and without the detector's summary) to Liquid AI's `liquid/d1.3-ultra` decision model via OpenRouter and attaches advisory
verdicts: `supports`, `contradicts` or `uncertain`. Verdicts never change an
outcome or the exit code. A packet whose code does not fit (6,000 characters per excerpt, 4 excerpts) is not sent and
reads `uncertain`. One request per packet; failures skip that packet only. Excerpts are read from
the working tree at `--root`, so review the commit the report was audited at. Use `--jev-dry-run` to see exactly what would be sent
and `--jev-cache <dir>` to reuse answers (the directory must be a directory or not exist yet; a file or an empty path is an error, exit 1). Source goes to OpenRouter and Liquid AI. This is one of two network uses in `trellis review` (the other, `--haiku`, can instead run on your Claude Code login).

`--haiku` (needs `OPENROUTER_API_KEY`, the same key as `--jev`) asks `z-ai/glm-5.3-flash` via OpenRouter for advisory design findings.
Each `ask-agent` co-change pair (at most 3) goes in one request with its coupling evidence and
asks whether one decision is encoded in both files; modules with other findings (at most 5) get
a sweep over four categories (information leakage, temporal decomposition, special-general
mixture, design it twice). Files are masked as `file-1`, `file-2`, tests are excluded, and
requests over about 60k input tokens are skipped. Every finding quotes the code, and the quote
must be at least 12 characters and appear exactly once in its file; unverifiable findings are
dropped after one refill and counted. A refused, cut-off or failed request skips only that
request. `--haiku-dry-run` shows what would be sent. Never blocks, never changes the exit
code. Together with `--jev` this is the only network use in `trellis review`; both go through OpenRouter by default (`--haiku-provider claude-cli` sends the source to Anthropic instead) with `data_collection: "deny"` by default, so providers that retain or train on prompts are excluded (a request fails rather than falling back to one); `--allow-provider-data-collection` lifts it. `--design-review-unflagged` also sweeps the 2 largest production modules (40+ non-blank lines, no tests) that have no finding, so a problem no detector covers can still be found (candidates come from the audit's own source discovery, must be tracked by Git (outside a Git repository nothing says which files are local-only, so check `--design-review-dry-run` first), and exclude vendored, generated and test files; a full run sends at most 3 pairs, 5 flagged and 2 unflagged modules); it sends source the rules did not flag, so it is off by default. Each stage line shows its reported cost and elapsed time, and the design review stops after the request that takes its spend past $0.05, using a token-based upper-bound estimate when OpenRouter reports no cost (the remaining requests are listed as skipped). 

`--design-review-cache <dir>` (alias `--haiku-cache`) reuses finished design-review requests. One file per request is named by a SHA-256 of provider, model alias, rubric version, system prompt and the masked request body (the `file-1…` block and the instruction), so a changed source, prompt, model alias or provider asks again. A file holds only the verified findings (category, masked file name, line, quote, explanation up to 2000 characters), the dropped count and the model id the provider reported when the entry was made; refusals, cut-offs, failed requests and a failed refill are never stored. It stores the masked name, not the path, so the same content at another path is the same entry, and the file holds no path. No key, header or token is written. A file is a miss when it does not parse, its quotes no longer verify against the current source, its category is not one the request kind can produce (a pair request yields only `information-leakage`) or an explanation is over the bound. The directory is created `0700` and files `0600` (they hold source lines); temporary files get a random name and are created exclusively. The quoted lines are source code, so keep the directory outside the audited repository unless you want it there. **Alias limit:** the key holds the alias (`haiku`), not the model id the CLI resolved it to, so an alias that moves to a newer model keeps serving earlier entries until you clear the directory; the stage line shows `[ran <model id>]` from the entries it used, so a stale hit is visible. A hit costs nothing and the stage line reads `(N cached)`. The directory is validated like `--jev-cache`. There is no configuration-file equivalent for either cache (the Jev cache has none either); the `review:` section only carries rules and `maxDecisionPackets`.

`--design-review-provider openrouter|claude-cli` (alias `--haiku-provider`, default `openrouter`) picks who answers. `claude-cli` runs `claude -p --output-format json --model haiku` from your own Claude Code login: no OpenRouter key is needed or read. The flag is validated even when the stage is off, and `--allow-provider-data-collection` with `claude-cli` is an error (exit 1): it is an OpenRouter setting. **The source of the modules sent goes to Anthropic through that login**, under your Claude Code plan's terms.

*Cost.* The reply's `total_cost_usd` is recorded when the CLI reports one, and counts toward the same $0.05 stage cap as OpenRouter; when it reports none the stage uses its token-based upper bound. A subscription login has no per-call charge, but a Console/API-billed login does cost money, so do not read the stage as free.

*What the call is configured to do.* `claude -p --output-format json --model <alias> --tools "" --strict-mcp-config --disable-slash-commands --safe-mode --no-session-persistence --setting-sources "" --system-prompt <prompt>`, the prompt on stdin, in an empty temporary directory removed afterwards, with a 300 s limit per call. `--no-session-persistence` keeps Claude Code from writing the transcript (your source and the reply) to `~/.claude/projects`; without it each call leaves a local copy of the source there, and older transcripts from earlier runs of this feature (before the flag) may still exist and can be deleted. `--safe-mode` needs a recent Claude Code (2.1 or later); an older binary rejects the flag and every call fails as `exit-1`. The environment is an allow-list: `PATH HOME LANG TERM TMPDIR USER LOGNAME` (the last two so the macOS Keychain login is found), the proxy and certificate variables `HTTPS_PROXY HTTP_PROXY NO_PROXY` (and lowercase forms) `NODE_EXTRA_CA_CERTS SSL_CERT_FILE`, and `CLAUDE_CONFIG_DIR`; never `ANTHROPIC_*` or `OPENROUTER_*`.

*What is not guaranteed.* The system prompt is appended to Claude Code's own SDK identity and environment block, not a bare model call. `HOME` and `CLAUDE_CONFIG_DIR` are inherited (the login lives there), so the CLI can still read what is there; `--safe-mode` disables user CLAUDE.md, memory, plugins, skills and hooks as far as the CLI documents it, but admin-managed (policy) settings still apply and may route the call elsewhere (a different endpoint or gateway than your personal login). Treat the isolation as "no tools, no project context, no transcript, no API key in the environment", not as a sandbox.

*Failures.* Classification reads the CLI's JSON envelope (`is_error`, `api_error_status`), never digits in the output. Retried twice with backoff (1 s, 2 s): transient failures, `overloaded` (529/5xx) and unreadable answers. Fatal, stopping the stage at once with the rest listed as skipped: a missing `claude` binary, a login failure (401/403 or the CLI's logged-out message) and a usage limit (429), because every other request would hit the same wall. The stage also stops after a time budget (default 20 minutes, `--design-review-time-budget <minutes>`); the remaining requests are listed as skipped and the stage reads `incomplete` with the reason, never the CLI's output. The runner is shared with the research harness and `scripts/aposd-gold-cli-juror.ts` (`src/review/claude-cli.ts`). A different provider is a different cache key. An unknown provider name is an error (exit 1).

Exit codes: both stages are advisory. `trellis review` exits `0` or `2` only from blocking outcomes of the deterministic rules; an incomplete, unavailable or failed model stage never changes it. An invalid provider name or cache path exits `1`.

Neutral flag names `--decisions`, `--decisions-dry-run`, `--decisions-cache`, `--design-review` and `--design-review-dry-run` are the documented spellings; `--jev*` and `--haiku*` remain as aliases.
