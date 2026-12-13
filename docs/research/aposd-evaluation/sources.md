# Extra example sources

Research only; nothing here feeds scoring and no model runs on an audit path. Every item goes into
its own pool, `source: "extra:<name>"`: never mixed into the 510 items or the devised labels, never
used for a held-out claim. Labels come from a blind Anthropic CLI jury that sees only the code and
the question, so they are model-labelled, never gold. The four held-out repositories (jinja,
packaging, pydantic, sqlalchemy) are excluded from any mining used for tuning.

`scripts/aposd-extra-sources.ts <source> --out <dir>` writes `<source>.blind.json` (id, kind,
question, excerpt: the same shape as `aposd-dump-routed.ts`, so the jury scripts read it),
`<source>.key.json` (hints, roles, pair ids; never the code) and `run-log.json`. Outputs must sit
outside the repository (`--allow-in-repo` overrides). The run log records only the hosts the
fetchers actually hit.

| source | name | status | volume | licence handling |
| --- | --- | --- | --- | --- |
| HF code-review triplets | `extra:hf-codereview` | built, not run here | unknown until run | unconfirmed: fetched at run time, only ids and hashes committed |
| Keyword-mined commits | `extra:commits` | run | 0 pairs | commit hashes and paths only |
| tryceratops fixtures | `extra:tryceratops` | run | 21 files | MIT, committed with licence and SHA |
| smellcheck | none | not ingested (project not confirmed) | 0 | no fixtures |
| Pylint bad/good pairs | `extra:pylint` | run | 6 pairs (12 items) | GPL, run-time temp dir only, never committed |
| Model-written hard negatives | `corpus/aposd-hard-negatives/` | authored elsewhere; checker built | 40 files seen by the checker | author model family differs from Liquid/GLM |

## 1. HuggingFace `ronantakizawa/github-codereview`

`src/research/extra-sources-hf.ts`. Python triplets (review comment, before, after). A comment that
matches the shallow keywords (wrapper, pass-through, just calls, adds nothing, thin wrapper)
labels the pair `shallow-module`; one that matches the density keywords (swallow, bare except,
catch and ignore, too many try) labels it `exception-density`. The before code is a candidate
positive and the after code its paired negative. The jury labels each blind to the comment.

The fetcher takes an injectable `fetch` over the datasets-server rows API and reads column names
through alias lists (`comment`/`review_comment`, `before`/`code_before`, `after`/`code_after`,
`language`), because the real schema was not inspected. The sandbox blocks huggingface.co, so only a
fixture test covers it; the owner runs it on a machine with access:

```
bun scripts/aposd-extra-sources.ts hf --out <dir outside repo> --ids-out hf-ids.json
```

If the column names differ, the rows parse to zero triplets and the run log shows the row count
with no items: extend `ALIASES`. The licence is unconfirmed, so rows are held in memory and written
only to `--out`; the committable artefact is `--ids-out` (ids, kinds, roles, pair ids, SHA-256 of
the text) plus the filter in the source file.

## 2. Keyword-mined commits in the pinned repositories

`src/research/extra-sources-commits.ts`. Commits in `pin..tip` (history deepened with
`git fetch --shallow-since`, same step as the survival test) with one parent whose subject or body
matches the survival ActRef pattern or `(remove|drop) (redundant )?(try|except)`,
`define .* out of existence`, `stop raising`. The unit comes from the diff: a hunk header naming a
class gives a shallow-module candidate, `try:`/`except` lines give a module candidate. Parent
version is the candidate positive, child the paired negative. Test paths are skipped. Only commit
hashes and paths go in the key; the code is read at run time.

Run on the 12 pinned repositories (eight after the held-out four): 0 pairs. The only match in a
tuning repository touched a numpy test file, which is skipped. The three-month window is too
short for this source; it needs a deeper window (a different `--shallow-since`) to give the 0-30
the design expected.

## 3. MIT fixtures (`corpus/aposd-external/`)

- tryceratops (https://github.com/guilatrova/tryceratops, commit
  ca149be9a5c6169b77bf70991d2f87661158d283): MIT, confirmed in the committed `LICENSE`. 21 sample
  files under `violations/` and `ignore_comments/`. Single-function exception shapes: use them
  as unit tests of facts and as N2/exempt probes, not as module positives. The rule in the file
  name is a hint only; the jury labels the module-level question.
- smellcheck: not ingested. The name is ambiguous on GitHub; the one candidate looked at (cheickmec/smellcheck, MIT) has no standalone sample files, and the owner has not confirmed which project is meant, so nothing is committed.

## 4. Pylint bad/good pairs

`src/research/extra-sources-pylint.ts`. `doc/data/messages/<c>/<symbol>/{bad,good}.py` from
github.com/pylint-dev/pylint (sparse blobless clone at run time, into a temp directory that is
removed afterwards). Pylint is GPL and reuse is unconfirmed, so nothing is committed and the
network-reading path has no committed test; the reader is tested on a temp tree. Symbols:
`broad-exception-caught`, `bare-except`, `try-except-raise`, `raise-missing-from` (density);
`too-few-public-methods`, `useless-parent-delegation` (shallow). Run on revision
b9cb1b6798a0f471fcde49f6883fab7b2395220a: 6 pairs. The pairs give direction only (bad above good);
snippets are tiny, single-purpose examples and say little about real modules.

## 5. Model-written hard negatives

Another agent authors these under `corpus/aposd-hard-negatives/` (thin-but-justified classes,
dense-but-justified modules in bands M1-M3 / N1-N4). The author family must differ from Liquid/GLM,
and the Anthropic jury shares a family with the author, which is a stated bias risk.
`scripts/aposd-hard-negatives-check.ts [dir]` runs triage over the directory, prints the band per
unit, and rejects (exit 1) any file with a flagged unit, no routed unit, or no triaged unit. At the
time of this run it saw 40 files, all routed.

## Reachability seen by the fetchers

| host | seen | result |
| --- | --- | --- |
| github.com (clones, sparse clone, `--shallow-since` fetch) | survival, commits, pylint, fixtures | reachable |
| raw.githubusercontent.com | not used (fixtures came from a shallow clone) | not exercised |
| huggingface.co / datasets-server | not hit | blocked in the sandbox per the owner; unexercised |
| figshare.com | not hit | blocked in the sandbox per the owner; unexercised |
