# APOSD gold set: sampling and labelling

Research only. Nothing here feeds `trellis audit` or scoring, and no model is involved.

## Draw the label file

```bash
bun scripts/aposd-gold-sample.ts --prepared-root <dir with the 12 pinned checkouts> \
  --seed trellis-aposd-gold-1 --labels labels.json --key key.json
```

- Checkouts are the 12 repos in `corpus/python-calibration/manifest.json`, one directory per repo id.
- Per finding kind: up to 30 flagged and 20 unflagged units, drawn by seeded hash (same seed, same sample).
- 4 repositories are held out, chosen by the seed. Each kind and stratum gets a proportional held-out quota.
- Kinds with too few flagged units are listed as shortfalls in `key.json`, not an error.

## Label file format (`labels.json`)

Each item has `blindId`, `kind`, `question`, `repository`, `path`, `startLine`, `endLine`, `excerpt`, `label` and `note`.
Set `label` to `"yes"`, `"no"` or `"unsure"`; "yes" always means the finding would be correct. The file does not say
whether Trellis flagged the item. `key.json` holds that, and which items are held out. Do not open it while labelling.

## Unit shapes and known limits

- Unflagged items come from each detector's own near-miss population: methods or functions of at most 4 lines, parameters only passed on, classes with at least 3 public methods (accessor pairs for trivial-accessors), and handler groups spanning 2 functions (the flag needs 3).
- Pass-through-variable items name the parameter in `focus`. Class kinds show a skeleton (class line plus each method head); repeated-handler shows every member handler; exception-density shows every try block. Decorators are included.
- Shallow-module covers classes only; flagged module-level units are left out.
- Excerpt length still correlates a little with flagged status for class, handler and density items, because flagged units have more members. Treat it as a small residual tell.
- A kind with no flagged items (trivial-accessors in this corpus) is skipped entirely.
- `scope.source` classification from the manifest is not applied.
- The held-out slice quota is proportional to repository share; a slice that cannot fill it is backfilled from the other, and `key.json` records shortfalls.

## Second review changes (seed `trellis-aposd-gold-2`)

- Pass-through-variable items show the whole chain for flagged items and the receiving function plus its callees for unflagged ones; chain hops of flagged findings are excluded from the unflagged pool.
- Class kinds draw unflagged items from top-level public classes with at least 3 public non-dunder methods, excluding Protocol, ABC and enum-like bases. Multi-line decorators are included in excerpts.
- `key.json` records pool sizes per kind and stratum. Recall in `gold-metrics.ts` is an estimate weighted by those pool sizes (flagged pool x precision against unflagged pool x missed rate), not the raw sample ratio.
- The held-out gate fails below 5 held-out flagged items, counts "unsure" as not correct, and fails while any held-out flagged item is unlabelled.
- Not fixed: repeated-handler unflagged groups have exactly 2 parts (threshold is 3), so that kind is not fully blind. Module-level shallow findings are not sampled. `thresholdSweep` needs per-item scores, which the key does not store yet.

## Model jury (replaces human labels; "model-labelled", never gold)

`scripts/aposd-gold-jury.ts` merges per-juror label maps (`<name>-<chunk>.json`, blinded: jurors see `labels.json` chunks, never `key.json`) into a label file by strict majority; any split is "unsure". It reports Fleiss and pairwise Cohen kappa, per-kind precision, estimated recall and the scaled held-out gate. A rule may block only if jury precision clears the gate and the history test points the same way; otherwise advisory. The first run used Opus, Fable and Sonnet. A non-Anthropic juror (not Liquid or GLM) still needs a live OpenRouter key, which lives on the maintainer's machine.
