# APOSD detectors: improvement against the model-labelled benchmark

Provenance: labels are model-labelled, not human gold. The first 260 items were labelled by the majority of four Anthropic jurors (Opus, Fable, Sonnet, Haiku; Fleiss kappa 0.50). Liquid d1.3-ultra also labelled them but agreed only weakly (kappa 0.23 against the Anthropic majority, 43% "unsure"), so it was not used to freeze labels. Liquid is also the checker's own decision stage, so its agreement would not have been independent anyway. Two later tune-only expansions (120 and 130 items) were labelled by Opus, Fable and Sonnet (kappa 0.69 and 0.71). Any split among jurors counts as "unsure" and is ignored in scoring.

> **Superseded for pass-through-variable and repeated-handler (see the 2026-12-13 section below):** their held-out items were later read to design rules, so their held-out numbers here are no longer independent.

Tuning used only the 8 non-held-out repositories. Held-out aggregates were printed by the scorer after every iteration, so they are not a pristine final check; no held-out item was ever shown to a designer or implementer.

## Results (flagged TP / FP / FN on labelled items; tune sample grew from 260 to 510 items, so tune rows are not like for like)

| Rule | Before: tune precision | After: tune precision | Held-out FP before to after | Held-out precision before to after |
|---|---|---|---|---|
| pass-through-class | 0.25 (5/15/1) | 0.83 (5/1/1) | 1 to 0 | 0.00 to no flags |
| repeated-handler | 0.33 (4/8/1) | 1.00 (4/0/1) | 0 to 0 | none; held-out recall 0 of 3 unchanged |
| shallow-module | 0.00 (0/17/0) | no flags on tune | 8 to 1 | 0.00 to 0.00 |
| exception-density | 0.00 (0/9/0) | no flags on tune | 4 to 1 | 0.00 to 0.00 |
| pass-through-variable | 0.69 (9/4/0) | 1.00 (90/0/4) | 3 to 3 | 0.57 to 0.57 |
| pass-through-method | 0.87 (13/2/0), 0.72 on the first expansion | 0.91 (74/7/3); 0.90 (37/4/1) on the final fresh 130 items | 1 to 1 | 0.83 to 0.83 |

The fresh 130-item expansion was drawn after iteration 3 and used by no designer, so it is the cleanest out-of-sample check: pass-through-method 37 TP / 4 FP, pass-through-variable 44 TP / 0 FP.

## What changed
1. Iteration 1: pass-through-class needs 3 forwarders to one `self` delegate; repeated-handler skips handlers that delegate to one helper and groups by caught type; shallow-module became an absolute rule on classes, not a decile ranking.
2. Iteration 2: exception-density retired the try-rate rule for "3 or more silent broad handlers"; pass-through-variable uses the shortest chain unless one site is 4 or more layers deep; collaborator delegation counts for repeated-handler.
3. Iteration 3: pass-through-method exempts slot implementations of a stub in a workspace base, private-class factories, and container operations on a private container attribute. Corpus flags 514 to 494 on production code.
4. Iteration 4: fresh expansion and re-measure; no detector change was justified by the remaining 4 pass-through-method false positives.

## Caveats
- Exception-density and shallow-module have no "yes" label anywhere. Their drop to near-silence is abstention, not demonstrated precision. Corpus-wide they now flag 7 and 5 units.
- Held-out precision for pass-through-variable (3 FP) and recall for repeated-handler (0 of 3) did not move; nothing visible on the tuning side explained them at the time. Superseded: the 3 FPs were later diagnosed and fixed (see below), so that held-out figure is no longer independent.
- Pass-through-method still has about 394 unlabelled corpus flags; its precision rests on samples of 81 plus 41.
- Not done: the ActRef refactoring-history test, the mechanical injectors, the model-stage harness (PR 3) and extra sources (PR 4).

## 2026-12-13: pass-through-variable, repeated-handler, pass-through-class

Deterministic only, no model calls. The 12 calibration repositories were fetched
again at their pinned commits, and the baseline table above was reproduced first.

**Held-out is no longer clean for pass-through-variable or repeated-handler.**
The individual held-out cases were read to find causes. The held-out numbers
below are a check that the change does what it was meant to, not an independent
measurement. A clean re-measure needs a fresh labelled draw, which needs model
jurors and was not run.

### pass-through-variable

Cause of the 3 held-out false positives: the middle function passes the parameter
to a converter and keeps working with the result (`(arr, mask) = _replace_nan(a, 0)`,
`dtype = _get_dtype_of(obj)`, two `_read_bytes(fp, ...)` reads). That layer uses
the value, so it is not a conduit.

Rule: a layer below the root ends the chain when every place it passes the
parameter is a plain (non-method) call that takes it as the first argument, takes
no other parameter of the layer, and binds a result that the layer's own body
reads for something other than returning it.

| Sample | Before (TP / FP / FN) | After |
|---|---|---|
| Tune, 510 items (v3) | 90 / 0 / 4 | 90 / 0 / 4 |
| Tune, fresh 130 expansion (v4) | 44 / 0 / 3 | 44 / 0 / 3 |
| Held-out | 4 / 3 / 1 | 4 / 0 / 1 |

Corpus flags went from 191 to 187, counting test files (186 to 183 in the
scorer's production-only count): 6 removed (the 3 above, two twins of them in
the same files, one in a test file) and 2 added in SQLAlchemy, where a
`set(states)` that used to leave a chain unconfirmed now counts as a use. The 2
added flags are unlabelled.

The conditions were chosen against the labelled data. Simpler versions removed
the false positives but also removed true positives (between 3 and 66 tune
items), and excluding reads inside nested functions keeps one tune item
(`make_attrgetter`). Treat the rule as fitted.

One check on code it was not built on: on the Python 3.15 standard library
(tests excluded) it removed 9 of 113 flags and added none. The seven distinct
middle functions behind those 9 all convert the value and then use it. This was
read by the author of the rule, not labelled independently.

### repeated-handler: no change

Held-out recall stays 0 of 3. All three are pairs, and the threshold is 3
functions. A rule that flags pairs whose handler has two or more statements was
tried: it finds 1 of the 3, adds 3 other flags (2 in tests), and matches no
labelled tune pair either way, so there is no precision evidence for it. The
other two held-out pairs are single statements, the same shape as tune pairs
labelled "no". The hard-negative and devised corpora contain no handler cases and
say nothing about this rule.

### pass-through-class: no change, not measurable on held-out

All 8 held-out labels are "no". Across the 4 held-out repositories only 3 classes
have 2 forwarders to one delegate (1 in production code, `click` `Context`, 2 of
26 public methods) and 9 have 1. The held-out set has no positive case to find,
so it cannot tell a detector gap from an absence of the pattern. The threshold
was not lowered.
