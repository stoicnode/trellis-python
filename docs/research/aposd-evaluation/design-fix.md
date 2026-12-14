# Design-fixed outcome of the survival test

Research only: nothing here feeds scoring, and no model is called. The commit-history survival
test ([survival.md](survival.md)) measures undirected churn (gone-or-changed), so a reformat or an
unrelated rewrite counts like a design fix. Design-fixed is the directed outcome: did the unit's
own APOSD rule metric move to the healthy side because the design changed?

This outcome was defined after the gone-or-changed results were in, so it is post hoc with respect
to that history. Its rules and margin were fixed in `src/research/design-fix.ts` before it was run
on the data and were not changed afterwards. Existing tools (PyRef, Python RefactoringMiner, pyref2,
ActRef) label what refactoring happened, never why; this categoriser labels which design problem
the unit's own rule measures. The pyref2 cross-check was not built.

## Categories

| category | meaning |
| --- | --- |
| `fixed` | the rule metric improved past the margin, or a class was inlined into other code |
| `worsened` | the metric moved past the margin toward flagged territory |
| `unrelated-change` | the unit changed but the metric stayed inside the margin (reformat, growth that kept the ratio) |
| `removed` | deleted with no absorption evidence (feature removal, not a design fix) |
| `unchanged` | the same text, or untouched and unmeasurable |
| `ambiguous` | evidence conflicts or sits near the margin; gets a model packet |

The outcome counts `fixed` only. The report also shows ambiguous pairs dropped and ambiguous
counted as fixed to bound that choice.

## Rules per kind

The rule is the same for flagged cases and exempt controls. A triage band is evidence, never a
precondition, so a control that improves by the same margin counts as fixed too.

- **shallow-module** (class). Metric: `depthRatio` (closure sloc per public method and caller
  parameter; higher is healthier). A class that is gone but whose body is found in one other file
  (`absorbingFile`, the 60% line share rule behind the `merged` outcome) is `fixed` (Inline Class).
  A surviving class is tracked to its renamed path or the one other file defining it.
- **exception-density** (module). Metric: handlers per module sloc (lower is healthier). A reading
  only counts when the handler count moved the same way, so dilution by growth and concentration
  by shrinkage are `unrelated-change`. A module absorbed into another file is `ambiguous` (the
  metric cannot be attributed across files).
- **pass-through-method, pass-through-variable, pass-through-class, repeated-handler** are not
  implemented: the survival units come from the shallow-module and exception-density triage records
  only. `KIND_RULES` is a `Record<UnitKind, KindRule>`, so adding a unit kind fails the typecheck
  until its rule is written.

## Margin

`DESIGN_MARGIN = SLOC_TOLERANCE = 0.25`, the test's own size tolerance for matching a control to a
case ("materially the same size"), so no new constant. A metric is `better` when it moved by a factor
of at least 1.25 toward healthy, `worse` at 1/1.25 or beyond, and `near-better` from a factor of
1.125 (`NEAR_MARGIN_SHARE = 0.5` of the margin) up to the margin.

Ambiguous when: the movement is `near-better`; the metric improved past the margin but triage still
flags the unit; a changed unit has no triage record at the pin or the latest checkout; a density
module was absorbed elsewhere. Order of decision: unchanged text, removed, merged, then the metric.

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
