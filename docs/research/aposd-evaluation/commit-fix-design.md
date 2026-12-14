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
  `.py`, test-only commits excluded; a commit with any touched file over 300 kB is skipped whole.
  Arms are chosen by signals the scorer never reads:
  - **keyword**: the subject matches the simplifying-change keyword pattern (and, with `--actref`,
    the ActRef-labelled commits are categorised as a separate `actref` arm);
  - **control**: no keyword, matched to each keyword case on repository and touched-line-count
    bucket (1-10, 11-50, 51-200, 200+). When a repository has no unused control in the case's
    bucket, any unused control is taken and the report counts how often that happened;
  - **structural**: no keyword, but the diff removes a class, 2+ forwarders or 2+ handlers. Kept
    for coverage only. It is chosen by the structure the rules credit, so it is never compared with
    the control.
  Sampling is seeded.
  The report compares the fixed rate of keyword against control with Fisher's exact test and a
  Newcombe interval, and says what that can and cannot show: it checks that the rules respond to
  commits their authors call simplifications, not that any label is correct.
- `--actref <file>`: ActRef-style JSON, JSON Lines or CSV with a repo URL (or `owner/name`), a commit
  hash and optional refactoring-type labels; column names are matched loosely and validated with
  zod. ActRef is on figshare and must be fetched by the operator; nothing downloads it.

```
bun scripts/aposd-commit-fix.ts [--actref actref.csv] [--packets packets.jsonl] \
  [--out docs/research/aposd-evaluation/commit-fix.md]
```

The published run in [commit-fix.md](commit-fix.md) used exactly (output path aside):

```
bun scripts/aposd-commit-fix.ts --sample 400 --max-examine 150 --window-months 24 \
  --seed commit-fix-1 --clone-root /tmp/cf-clones --concurrency 3
```

with the survival manifests as the defaults and no `--tips`, so each repository ends at its default
branch tip on the day of the run (2026-12-14); `--sample 400` is 16 keyword commits per repository
at most, and keyword commits are rare, so the realised keyword arm is far smaller.

## Limits

Categories are rule-derived and not human-validated. Only Python files touched by the commit are
measured, so cross-file effects outside them are invisible. Squash commits mix several changes and
tend to land in `mixed` or `ambiguous`. Control commits are ordinary, not proven design-neutral.
