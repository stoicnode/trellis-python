# Real routed contrasts for the model-stage ship gate

Research only. Nothing here feeds scoring or runs on an audit path, and no model runs in the
build (the jury and the fix author are separate agent sessions). The ship gate (see
[model-harness.md](model-harness.md)) needs at least 8 independent contrasts per kind: a
violation unit routed to the model and a clean counterpart. Until now only injected fixtures
supplied them. Real code has no natural twins, so a contrast is the same unit at two points,
built two ways. Every label is model-made (a blind jury), never gold.

## Source A: history before/after pairs

From the survival machinery (`survival-orchestrate.ts`, the same windows 24/12/3 months, the
manifest and the survival-only repositories). For every unit that triage flagged or routed
(`flag`, `needs-model`) at an old pin and whose survival outcome is `changed` at the latest tip
(normalised line Jaccard under 0.5, or a changed public set; a rename is followed through
`git diff -M`), a candidate pair is emitted: BEFORE is the unit at the old pin, AFTER the same
unit at the tip. A merged exception-density module counts only if exactly one tip file holds at
least 60% of its lines; a merged class names no tip unit and is skipped (counted as an ambiguous
merge). Unflagged units that changed are controls, never contrasts. One pair per unit, keeping
the oldest pin. Held-out repositories (`--holdout-repos`) stay in the set, tagged `heldout`; the
harness reports them in aggregate only.

## Source B: model-written minimal fixes for real jury-yes units

For the real units a blind jury labelled `yes` (`routed-labels.json`, read through an explicit
`--routed` path and nothing else in the data directory) a model that is not Liquid or GLM
(Claude Opus) writes the smallest behaviour-preserving cleanup. This repository builds only the
tooling; it authors nothing.

```bash
bun scripts/aposd-contrast-fixes.ts prepare --routed <routed-labels.json> \
  --prepared-root <calibration checkouts> --out /tmp/contrast/fixes
# author: edit /tmp/contrast/fixes/<id>/work.py for each unit, following TASK.md
bun scripts/aposd-contrast-fixes.ts verify --dir /tmp/contrast/fixes
```

`prepare` writes per unit `<id>/before/` (the untouched scope), `<id>/work.py` (the file to edit)
and `<id>/task.json` (its public names and hash), plus `TASK.md`, `tasks.json` and `tasks.sha256`
(the hash of `tasks.json`, recorded at prepare time). `verify` first refuses a `tasks.json` that
no longer matches that hash, then checks each task: its directory and unit path stay inside the
fixes directory (no `..`, no symlinked work file); `before/<path>` still hashes to the recorded
`originalSha256`; the work file changed; it parses (the repository's Python parser, not
`python3 -m py_compile`, which was run separately on the accepted files and passed); its public
names are unchanged, as owner keys of non-private callables and classes together with each
callable's parameter names; and triage takes the unit out of routing (no longer recorded or
`exempt`) or keeps its band with a strict subset of its band identifiers. A move to `flag`, grown
band identifiers, or the same routing are rejected. Accepted fixes get `<id>/after/` and an entry
in `candidates.json`; every contrast, fixes included, is tagged held-out by its violation
repository at dump time. Shallow-module has 0 real yes units, so it has no Source B; the hard negatives
(`corpus/aposd-hard-negatives`) remain an unpaired negative pool, not contrasts.

## Packets

Both sides are built through the real triage and `buildPackets` path (`contrast-items.ts`): the
same `file-N` masking, the same spans, no band, no detector summary, preamble off and on. Paths
read from `contrasts.json` are data: a side must resolve inside its root by name and by real path,
and the unit file must not be a symlink, or the pair counts as unlocatable. The
violation side keeps what triage chose to show; when it is a partial exception-density packet the
clean side is rebuilt on the same top-level functions found by name, with the same partial note.
A pair whose sides still show different shares of their unit is `shapeConfounded` and left out
of the gate (shown in the all-contrasts direction table).

The blind excerpt is the masked excerpt text only. Jev's packets also carry the partial-view note
("Showing N of M functions."); the blind excerpt omitted it in the run reported below.
`aposd-contrast-dump.ts --partial-note` adds that sentence to partial excerpts. It is off by
default, and the jury already ran without it, so the reported results are without it.

## Blind jury of pairs

```bash
bun scripts/aposd-contrast-dump.ts --manifest corpus/python-calibration/manifest.json \
  --extra-manifest corpus/python-calibration/survival-extra-manifest.json \
  --clone-root /tmp/contrast/clones --tree-root /tmp/contrast/trees \
  --out /tmp/contrast/blind.json --key-out /tmp/contrast/key.json \
  [--fixes-candidates /tmp/contrast/fixes/candidates.json --fixes-root /tmp/contrast/fixes] \
  [--holdout-repos a,b,c,d] [--counts-out /tmp/contrast/counts.json]
```

`blind.json` has `{id, kind, question, excerpt}` for both sides of every pair as separate items in
one shuffled list; ids are salted hashes with no side or pair information. `key.json` maps each id
to `{pairId, side, source, repo, path, kind}` plus the whole contrast; keep it from the jurors.
Jurors are Opus, Sonnet and Haiku (agents; never Fable); each writes a map from id to
`yes`/`no`/`unsure`, in a file named after the juror (`opus.json` or `jury-opus.json`). The join
requires exactly these three. Then:

```bash
bun scripts/aposd-contrast-join.ts --key key.json --jury opus.json,sonnet.json,haiku.json \
  --out contrasts.json
```

A pair becomes a contrast only if the 3-model majority says BEFORE `yes` and AFTER `no`
(strict). The join also prints counts per source, kind and held-out tag for yes/no, yes/yes,
no/no, no/yes and unresolved. `contrasts.json` is
`{pairId, kind, source, cluster, heldout, violation, clean, meta, juryVotes}`; it holds no code.
Votes are in juror-name order.

## Harness

```bash
bun scripts/aposd-model-harness.ts --source real-contrast --contrasts contrasts.json \
  --prepared-root /tmp/contrast/trees --latest-root /tmp/contrast/trees \
  [--fixes-root /tmp/contrast/fixes] --arm force-all --preamble off
```

History sides are read read-only from `--prepared-root` (old pins) and `--latest-root` (tips),
fixes sides from `--fixes-root`. Pairs enter paired direction and the gate as independent contrasts:
contrasts sharing a `cluster` (the violation's repository and file) are one, and so are
contrasts whose clean sides share a tip location (`cleanCluster`, repository and file); the
violation side must be `needs-model`. Held-out contrasts load as held-out items and appear only
in the held-out aggregate, never in direction or the gate. The gate rules are unchanged. The report gives the verdict pooled (`all`, which
includes real-contrast) and on `real-contrast` alone, and the direction tables list real-contrast
and injected rows separately.

## Reproducing the real-contrast run on another machine

Everything the run needs is in the repository except the history trees, which are re-exported
from github.com at the exact commits `contrasts.json` records (`meta.pin`, `meta.tip`). The
Source B files are committed under [`corpus/aposd-contrast-fixes/`](../../../corpus/aposd-contrast-fixes):
`<unit-id>/{before,after}/<path>` is the single file per side (an exception-density unit needs
nothing else for triage and packets; the packets were checked identical to the full-tree ones),
and each `PROVENANCE.md` names the upstream repository, pinned commit, licence (full upstream
text) and that the `after` file is modified by Claude Opus, cleanup only. Three of the seven
authored fixes are committed, the three that survive the strict rule (sqlalchemy oracle
`base.py`, dateutil `_parser.py`, click `testing.py`; licences MIT, Apache-2.0/BSD-3-Clause,
BSD-3-Clause). The other four failed the strict rule and no contrast uses them.

```bash
# 1. History trees only (7 contrasts: numpy, tornado, click; one blobless clone each, https to
#    github.com only, no target command). Pins are read from contrasts.json, never re-derived.
bun scripts/aposd-contrast-trees.ts \
  --contrasts docs/research/aposd-evaluation/data/contrasts/contrasts.json \
  --tree-root /tmp/contrast-trees --clone-root /tmp/contrast-clones
#    add --plan-only to list the exports without touching the network; manifests default to
#    corpus/python-calibration/{manifest,survival-extra-manifest}.json

# 2. Plan (no key, no model): expect 14 items for 7 contrasts, 70 requests, worst case about
#    USD 0.13 per preamble setting (force-all, k=5)
bun scripts/aposd-model-harness.ts --source real-contrast \
  --contrasts docs/research/aposd-evaluation/data/contrasts/contrasts.json \
  --prepared-root /tmp/contrast-trees --latest-root /tmp/contrast-trees \
  --fixes-root corpus/aposd-contrast-fixes --arm force-all --preamble off --runs 5 --dry-run

# 3. Live: --juror jev (OPENROUTER_API_KEY in the environment) or --juror claude-cli; run each
#    preamble setting. Records and metrics must be outside the repository.
bun scripts/aposd-model-harness.ts --source real-contrast \
  --contrasts docs/research/aposd-evaluation/data/contrasts/contrasts.json \
  --prepared-root /tmp/contrast-trees --latest-root /tmp/contrast-trees \
  --fixes-root corpus/aposd-contrast-fixes --juror jev --arm force-all --preamble off --runs 5 \
  --record /tmp/jev-contrast-off.json --json /tmp/jev-contrast-off.metrics.json
#    repeat with --preamble on and a new --record/--json pair, then with --juror claude-cli
```

`--prepared-root` and `--latest-root` may be the same directory: old pins sit under
`<repo>/<window>/<scope>` and tips under `<repo>/tip/<scope>`. The dry run over trees built this
way printed byte-identical output to a run over the original session's trees.

## Run of 2026-12-14 (second dump, seed `contrast-1`)

The first dump used a wrong held-out list (`click`, `numpy`, `requests`, `sniffio`) and was
discarded before any model saw it. The second dump retagged with the held-out repositories
`jinja`, `packaging`, `pydantic` and `sqlalchemy`. Every window ran on all 26 repositories.

Candidate pairs (`counts2.json`; 56 before keeping one per unit):

| source | kind | pairs | violation routed (`needs-model`) | held-out |
| --- | --- | --- | --- | --- |
| history | exception-density | 21 | 21 | no |
| history | exception-density | 5 | 5 | yes |
| history | shallow-module | 2 | 1 (one `flag`) | no |
| fixes | exception-density | 7 | 7 | tagged at join (see below) |

Source B: 7 fixes were authored by Claude Opus (not Liquid or GLM) and all 7 were accepted by the
verifier. One, crackfortran, is only partly fixed: it still has band N2, so it is a shrunk set of
band identifiers, not an exit from routing. `counts2.json` records the fixes with `heldout: false`
because the dump then tagged only Source A; the join retagged by repository (one fix is
held-out), and the dump now tags fixes too. After the run the verifier gained the stricter checks
described above; the 7 fixes were re-verified under them in a copy and all passed.

Who ran the jury: the build session, through agents (Opus, Sonnet, Haiku), after the build. 70
blind items (35 pairs, both sides of each) were judged by all three; `yes` counts were 15 (Opus),
14 (Sonnet) and 24 (Haiku). Jury outcomes by source, kind and held-out tag (majority of three):

| source | kind | held-out | yes/no | yes/yes | no/no |
| --- | --- | --- | --- | --- | --- |
| fixes | exception-density | no | 2 | 2 | 2 |
| fixes | exception-density | yes | 1 | 0 | 0 |
| history | exception-density | no | 3 | 2 | 16 |
| history | exception-density | yes | 0 | 0 | 5 |
| history | shallow-module | no | 1 | 0 | 1 |

No `no/yes` or unresolved outcome occurred. The strict rule (BEFORE yes, AFTER no) keeps 7
contrasts: 6 exception-density (3 history, 3 fixes, one of them held-out) and 1 shallow-module
(history). That is fewer than the 8 independent contrasts per kind the gate needs, before the
held-out one is set aside (aggregate only) and before clustering, so the gate stays
`insufficient-data` for both kinds. No direction or verdict was computed from these 7.

Reproducibility artifacts (no code): [`data/contrasts/`](data/contrasts) holds `contrasts.json`,
the three juror maps (`jury-opus.json`, `jury-sonnet.json`, `jury-haiku.json`, id to verdict),
`key2.json` (id to pair, side, repository, path, kind and the contrast; code-free, but it names
the side of every id, so it stays away from any new juror), `counts2.json` and `join-rows.json`
(the join output above). `blind2.json` holds the excerpts, which are source code, and is not
copied; the contrasts re-locate their units in the pinned checkouts.

## Limits

- Association, not proof: BEFORE yes / AFTER no is decided by the jury, not assumed. "Changed"
  covers feature growth, refactors and regression to the mean, not only fixes of the flagged
  design problem.
- BEFORE units are chosen by the detector: only units triage already routes or flags can be a
  BEFORE, so the contrasts cannot say anything about what triage misses.
- Pairs are not controlled: AFTER differs from BEFORE in more than the thing under test.
- One model family. Source B AFTERs are written by Opus and judged by Opus, Sonnet and Haiku.
  If the claude-cli juror of a later harness run is also one of these jurors, the result is close
  to circular.
- Jury-agreement filtering keeps the easy cases and pushes the direction-right share upward: a
  pair survives only when three models agree it flipped.
- Both sides of each pair went into one blind file per juror. A juror could spot near-identical
  twins; salted ids do not prevent it.
- The blind excerpt omitted the partial-view note Jev receives (see Packets; the flag is off by
  default and the jury ran without it).
- Few pairs per kind: 7 strict contrasts in total, against the 8 per kind needed.
- The held-out tag follows a repository list the caller supplies; it is not re-derived.
- Source B parses with the repository's parser; `python3 -m py_compile` was run separately on the
  accepted files and passed.
