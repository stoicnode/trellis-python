# Commit design-fix categoriser

Research only: outside `trellis audit`, no scoring input, no model call; the only network is `git`
to github. Existing tools (PyRef, Python RefactoringMiner, pyref2, ActRef) label WHAT changed,
never WHY. This tool labels ONE commit by the APOSD design problem it fixed, and pairs that WHY
with a cheap WHAT label. Results: [commit-fix.md](commit-fix.md).

## Categories and rules

`shallow-module`, `pass-through-method`, `pass-through-variable`, `pass-through-class`,
`exception-density`, `repeated-handler`, `no-design-problem`, `mixed`, `ambiguous`.

For each touched `.py` file the parent and child versions are read with the hardened git runner
(`src/audit/safe-git.ts`) and measured with the trellis checker. Per kind, findings of the parent
that vanished for a design reason count as `fixed`; the verdict per kind is fixed, ambiguous,
worsened or none. Then:

- nothing fixed and nothing uncertain: `no-design-problem`;
- exactly one kind fixed and nothing uncertain or worse: that kind;
- several kinds fixed: `mixed`;
- fixed or uncertain alongside an uncertain or worsened kind, or only near-margin evidence:
  `ambiguous` (the only category that gets a model packet).

When a specific kind is fixed in a file, the general kind in the same file is not counted again
(pass-through-class over shallow-module, pass-through-method over shallow-module,
pass-through-variable over pass-through-method, repeated-handler over exception-density).

## Guards (reused from the design-fix categoriser)

Move, reformat and margin guards come from `design-fix.ts`, `design-fix-movement.ts` and
`design-fix-handlers.ts`, with the same `DESIGN_MARGIN`: a `git mv` or a class moved to another
file is never a fix; a text-identical-up-to-whitespace commit is `no-design-problem` before any
measurement; metric changes inside the margin are not fixes. Guards must not swallow real fixes:
tests cover an inlined class, removed forwarders, consolidated handlers, and a move plus edit.

## WHAT labels

Cheap, diff-derived, not a refactoring detector: Inline Class, Remove Parameter, Inline Method,
Rename Class and similar, or none. They only fill the WHAT-by-WHY cross-tab.

## Inputs

- Candidates mined from the repos pinned for the survival test (clone and shallow-since machinery of
  `survival-fetch.ts` and `survival-history.ts`), 24-month window, single-parent commits touching
  `.py`, test-only commits excluded. The refactoring-looking arm is chosen by diff structure (class
  removed, forwarders removed, handlers removed), not by message. The control arm is ordinary
  commits matched by repo and size bucket. Sampling is seeded.
- `--actref <file>`: ActRef-style JSON, JSON Lines or CSV with a repo URL (or `owner/name`), a commit
  hash and optional refactoring-type labels; column names are matched loosely and validated with
  zod. ActRef is on figshare and must be fetched by the operator; nothing downloads it.

```
bun scripts/aposd-commit-fix.ts --sample 150 --seed commit-fix-1 \
  [--actref actref.csv] [--packets packets.jsonl] [--out docs/research/aposd-evaluation/commit-fix.md]
```

## Limits

Categories are rule-derived and not human-validated. Only Python files touched by the commit are
measured, so cross-file effects outside them are invisible. Squash commits mix several changes and
tend to land in `mixed` or `ambiguous`. Control commits are ordinary, not proven design-neutral.
