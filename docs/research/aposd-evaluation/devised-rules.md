# Shallow-module and exception-density: devised corpus and redesign

Research only; nothing here feeds scoring. Real code had almost no positives for these two rules
(2 shallow and 4 density "yes" among ~156 mined candidates), so positives were devised.

- **Corpus:** `corpus/aposd-devised/` (61 files; shallow 17 pos/16 neg, density 15 pos/13 neg), written by
  Fable and put through three adversarial rounds (round 1 and 2 verdict REVISE; round 3 fixes applied).
  Best single-feature baseline is 73%, so surface features do not separate the labels. The corpus is
  synthetic: use it for recall and regression only, never precision or thresholds.
- **Score:** `bun scripts/aposd-devised-score.ts`. Final: shallow 6/17 found, 0 false alarms (S1 only);
  density 11/15 found, 0 false alarms (R1, R2, R2w, R3, R4).
- **Real code check** (3-model blind jury, `data/jury6/`, 17 flags from the first build): shallow 0/8
  real (deliberate proxies and adapters), density 2/9 real. After review fixes: 0 shallow flags and
  8 density flags on the 12 repos (2 jury-yes). The first build also fired 176 times on test classes.
- **Decision:** every finding is advisory (`PROMOTION_BAR`: at least 70% jury precision on at least 30
  real flags before any promotion). Shallow recall fell from 17/17 to 6/17 after the review removed the
  weak "few branches" rule and tightened pass-through matching; those misses are accepted, not tuned.
- Caveat: the real-code jury judged flags from sqlalchemy (held-out) too, and fixes were chosen by the
  Fable review, not by those items; no held-out-specific tuning was done.
