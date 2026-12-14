# Design-fixed outcome of the survival test

Research only: nothing here feeds scoring, and no model is called. The commit-history survival
test ([survival.md](survival.md)) measures undirected churn (gone-or-changed), so a reformat or an
unrelated rewrite counts like a design fix. Design-fixed is the directed outcome: did the unit's
own APOSD rule metric move to the healthy side because the design changed?

This outcome was defined after the gone-or-changed results were in, so it is post hoc with respect
to that history, and it is not pre-registered. The definition was written before the data run, but
this is not independently verifiable from the history: the rules, the code and the results landed
in one commit. The rules were revised afterwards in response to a review of those first results
(band removed from the verdict, guards added, sensitivity and net rows added), so the final
definition is not blind to the data. Existing tools (PyRef, Python RefactoringMiner, pyref2,
ActRef) label what refactoring happened, never why; this categoriser labels which design problem
the unit's own rule measures. The pyref2 cross-check was not built.

## Categories

| category | meaning |
| --- | --- |
| `fixed` | the rule metric improved past the margin, or a class was inlined into other code |
| `worsened` | the metric moved past the margin toward flagged territory |
| `unrelated-change` | the unit changed but the metric stayed inside the margin (reformat, growth that kept the ratio) |
| `removed` | deleted with no absorption evidence (feature removal, not a design fix) |
| `unchanged` | the same text, untouched and unmeasurable, or not substantially changed with the metric inside the margin |
| `ambiguous` | evidence conflicts or sits near the margin; gets a model packet |

The outcome counts `fixed` only. The report also shows ambiguous pairs dropped and ambiguous
counted as fixed to bound that choice.

There is no `near-worse` category. `near-better` is a possible fix, so it gets a packet asking "did
this change fix it?". A movement toward worse inside the margin can never be a fix, so it needs no
question and is an `unrelated-change` like any other small move.

## Rules per kind

One definition applies to flagged cases and exempt controls, and the verdict depends on metric
movement and structural evidence alone. The triage band (`bandBefore`, `bandAfter`) is recorded in
the evidence and never enters the verdict: only a flagged case can still be flagged, so a band rule
would treat the arms differently.

- **shallow-module** (class). Metric: `depthRatio` (closure sloc per public method and caller
  parameter; higher is healthier). A reading only counts when the structure it is a ratio over
  changed (public method count, interface parameter count or decision count; see Reformatting).
  A class that is gone but whose body is found in one other file (`absorbingFile`, the 60% line
  share rule behind the `merged` outcome) is `fixed` (Inline Class) only when the body is spread
  into functions or into a class that already existed at the pin. If a class that is new in the
  absorbing file holds at least 60% of the body, it is a renamed or moved copy and the unit is an
  `unrelated-change`. A surviving class is tracked to its renamed path or the one other file
  defining it.
- **exception-density** (module). Metric: handlers per module sloc (lower is healthier). The
  margin applies to the handler count itself: a better reading needs handlers to fall by at least
  the margin factor, a near-better one by the near margin, a worse one to rise by the margin, so
  dilution by growth, concentration by shrinkage and a one-handler change are `unrelated-change`.
  A fix is not counted when the handlers that left the module reappear in other files of the
  latest tree (a file split or move): the removed handlers are the pin's handler multiset minus the
  module's latest one, and a removed handler reappears when its normalised `except` block is a
  handler in another file or its function name is defined in another file of the latest tree and in no other file of the pin (names both trees already define, such as `run` or `__init__`, show no move). When at least 60% of
  them reappear the unit is an `unrelated-change`. A module absorbed into another file is
  `ambiguous` (the metric cannot be attributed across files).
- **pass-through-method, pass-through-variable, pass-through-class, repeated-handler** are not
  implemented: the survival units come from the shallow-module and exception-density triage records
  only. `KIND_RULES` is a `Record<UnitKind, KindRule>`, so adding a unit kind fails the typecheck
  until its rule is written.

### Reformatting

`depthRatio` counts physical lines, so re-wrapping the same code moves it. The guard compares
the unit's normalised text (whitespace and trailing commas removed): a shallow-module movement
(better or worse) is flattened only when that text is identical at the pin and the latest checkout.
Any real statement change, such as forwarders turned into methods with private helpers, still counts.
When a guard flattens a crossing, the evidence note names the guard.

## Margin

`DESIGN_MARGIN = SLOC_TOLERANCE = 0.25`, the test's own size tolerance for matching a control to a
case ("materially the same size"), so no new constant. A metric is `better` when it moved by a factor
of at least 1.25 toward healthy, `worse` at 1/1.25 or beyond, and `near-better` from a factor of
1.125 (`NEAR_MARGIN_SHARE = 0.5` of the margin) up to the margin.

Ambiguous when: the movement is `near-better`; a changed unit has no triage record at the pin or the
latest checkout; a density module was absorbed elsewhere. Order of decision: unchanged text,
removed, merged, then the metric.

## Regression to the mean

Cases are selected for an extreme (unhealthy) metric value at the pin, and controls are matched on
size and path depth only, not on the metric. Extreme units move back toward the middle with no
design change, so cases have more room to improve and controls more room to worsen. That biases the
fixed comparison toward the flagged arm, and the `worsened` counts per arm show whether the arms differ in that direction. Applying one definition to both arms makes the rule symmetric in form, not in effect, so
"same rule" is not evidence of symmetry. The report carries two partial checks, neither a
correction and neither able to show the effect is absent:

- **Baseline-matched sensitivity.** The pin metric of every unit is a badness (higher is worse;
  `-depthRatio` for shallow-module, handler density for exception-density). Within one repository
  window and kind, the worst quartile of exempt units starts at the nearest-rank 75th percentile of
  badness. The strict row keeps the independent pairs whose paired control is strictly above that
  cutoff, in a group of at least `MIN_EXEMPT_GROUP = 4` exempt units; the report counts the pairs a
  plain at-or-above rule would have admitted only through a small group or a tie. If fewer than `MIN_BASELINE_PAIRS = 30` pairs remain, a fallback row keeps every
  independent case and swaps its control for the one of the case's matched controls (up to three,
  within 25% size, same depth) whose pin metric is nearest the flag boundary, defined as the
  healthiest pin metric among the flagged units of that kind and repository window; ties go to the
  seeded hash. Both rows are deterministic given the seed.
- **Directional net.** Per arm, fixed and worsened counts side by side and their difference, plus a
  sign test over the per-pair net score (case score minus control score; +1 fixed, -1 worsened, 0
  otherwise; ties dropped; exact two-sided binomial p).

The report also prints an interpretation sentence beside the primary row, generated from its numbers:
with fewer than `MIN_DISCORDANT = 10` discordant pairs or a minimum detectable flagged rate above
`COARSE_DETECTABLE_RATE = 25%` the row is uninformative, not evidence of no effect.

## Reproducibility and tip drift

The latest commit per repository is in the Checkouts table of [survival.md](survival.md) (ten
characters). Default-branch tips move between runs, so a re-run can measure a newer tip.
`bun scripts/aposd-survival.ts ... --tips-out <file>` writes the full latest commit per repository
(`data/survival-tips.json` for the committed run) and `--tips <file>` pins a re-run to those commits.

## Ambiguous packets

`bun scripts/aposd-survival.ts ... --packets <file>` writes one JSON line per ambiguous matched unit
(`docs/research/aposd-evaluation/data/design-fix-packets.jsonl`):

```json
{"repository":"","kind":"","path":"","owner":"","question":"Did this change fix <problem>? Answer yes or no.",
 "evidence":{"rule":"","metric":"","before":0,"after":0,"bandBefore":"","bandAfter":"","outcome":"",
 "movement":"","latestPath":"","note":""},
 "before":{"path":"","text":"","truncated":false},"after":{"path":"","text":"","truncated":false}}
```

Snippets are capped at `SNIPPET_LINES = 60` lines (`truncated` says so); `after` is null when the
unit has no latest text. Repository ids carry the window (`click@24m`).
