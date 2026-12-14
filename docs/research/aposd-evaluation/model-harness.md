# Model-stage harness

Research only. It never runs on an audit path, feeds no scoring, and is not part of
`trellis audit` or `trellis review`. It measures whether the model stage (the Jev
packet question on units that triage routes to a model) earns its place, for the two
triaged kinds: `shallow-module` and `exception-density`.

## What it does

Each item is one unit (a class, or a module for exception density) with:

- the band the real triage gave it (`flag`, `needs-model` or `exempt`, with the band
  identifiers or the exemption reason), computed by `triageRecordsIn`, never read from a label;
- the masked packet the Jev stage would send, built by the real `buildPackets` (same masking,
  same spans, same question), once with the computed-count preamble and once without;
- a label (`yes` means the design problem is real) and, for contrasts, a pair id and role;
- a `view`: `whole` when the packet shows (nearly) all of the unit, `partial` when it shows only
  the spans triage chose (handler regions, key methods).

A juror receives only the packet, never the item, its label, band or pair.

A juror answers every asked item `k` times (`--runs`, default 5), run 1 over all items, then run 2,
and so on, so a spend stop leaves balanced partial data. Every raw answer is kept
(`--record`), and every metric can be recomputed offline from it (`--replay`).

## Items

| source | where it comes from |
| --- | --- |
| `devised` | `corpus/aposd-devised/labels.json`; contrasts in `corpus/aposd-devised/pairs.json` |
| `injected` | `corpus/aposd-injection-fixtures` with two mid-band injectors (below) |
| `real` | `--labels`, `--key`, `--prepared-root` (paths from the command line only) |
| `routed-real` | `--routed <file>`, `--prepared-root` (jury labels of routed units; below) |
| `real-contrast` | `--contrasts <file>`, `--prepared-root`, `--latest-root`, `--fixes-root` (blind-jury-confirmed before/after pairs of real code; see [contrasts.md](contrasts.md)) |

`pairs.json` lists only contrasts that the corpus README or a rationale names. Each entry carries
the text it rests on in `basis`. They are called contrasts, not twins: the two units are
different code that differ in the one thing under test, and several contrasts share a unit
(sm-p14 with sm-n02 and sm-n07, ed-n13 with ed-p04 and ed-p10, ed-p14 with ed-n09 and ed-n10).
The loader validates the file: every id must exist, the violation must be labelled positive, the
clean negative, and both must have the pair's kind. A typo is an error, not a silent gap. For
independence, contrasts that share a unit form a connected component and count once.

The two injectors (`src/research/violation-injectors-triage.ts`) aim at the routed bands rather
than the flag thresholds:

- `blanket-handlers` wraps two function bodies in `try: ... except Exception: return None`;
- `two-method-facade` appends a class forwarding two public methods of a class that has at least
  two plain methods.

Each yields a contrast: the injected unit (label `yes`) and the unmodified unit (label `no`).
Behaviour preservation is not claimed. Only these two kinds enter the harness. More seeds
(`--seeds h1,h2,h3`) give more independent contrasts.

### Packet shape in a contrast

The ship gate reads a direction across the two sides of a contrast, so both sides must show the
same share of their unit. Exception-density violation packets show only the handler spans that
triage chose; a clean module is exempt, has no finding, and would show the whole module. That
alone could produce a direction. The loaders therefore apply one span policy to both sides:

- injected exception-density contrasts: the clean twin's packet is rebuilt from the
  corresponding region, the same top-level functions of the unmodified source found by name,
  with the same partial note. Each such clean twin is its own item (`<pair>:clean`);
- any other contrast whose two packets show different shares (`view` differs) is marked
  `shapeConfounded` and left out of the ship gate. It still appears in the all-contrasts
  direction table, with a count of those left out. The devised exception-density contrasts are
  confounded this way, since the two units are different files.

Exempt and flag packets are harness-invented: the product never sends them to a model (exempt
units have no finding, flag units are decided deterministically), so the preamble counts and the
partial note on them are built by the harness from the unit's computed facts. Treat what a model
says about them as a probe of the question, not as stage behaviour.

Real items are re-located by candidate id under `--prepared-root`, so triage and packets are
rebuilt from source. Only yes/no-labelled items load. A shallow-module unit is unlocatable
unless a class starts at the line and triage knows that class by name in that file; unlocatable
and unsure-labelled items are counted and reported, not silently dropped. The loader opens files
read-only, writes nothing beside them, and has no default path into
`docs/research/aposd-evaluation/data/`. Held-out items load only with `--include-holdout`, are
then reported only as one aggregate row, and the dry run lists them only as a count.

### Routed real items (negatives in the routed band)

The devised routed band has no `no` labels, so end-to-end and accuracy need real negatives. Two
steps, neither with a default path:

```bash
# 1. Dump the routed units for a blind jury (outside the repo; --allow-in-repo to override)
bun scripts/aposd-dump-routed.ts --prepared-root <checkouts> --out /tmp/routed-blind.json \
  [--manifest <manifest.json>] [--key-out /tmp/routed-blind.key.json]
```

`--out` holds blind items for the jury: `{id, kind, question, excerpt}`. `id` is a stable hash of
`repo:path:line:kind`; `excerpt` is the exact masked packet text the Jev stage would send
(preamble-off, `--- file-N` headers). It carries no band, no counts-based verdict and no
detector summary, and the list is ordered by id. `--key-out` (default `<out>.key.json`) holds the
join: `{id, repo, path, line, kind, band}`. Keep the key away from the jurors.

The owner joins the jury's labels to the key and supplies the list:

```json
[{"id": "...", "kind": "shallow-module", "repo": "...", "path": "...", "line": 12, "label": "yes"}]
```

`label` is `yes`, `no` or `unsure`; `kind` may also be written `aposd.shallow-module`. Then
`--source routed-real --routed <file> --prepared-root <checkouts>` re-locates each unit
(the id must equal the hash of its fields; a class must start at `line`; a module uses line 1),
builds its packet through the real triage and `buildPackets` path and labels it. `unsure` items
are dropped and counted. `routed-real` metrics are reported on their own rows and are not part of
the `all` rollups or of the ship gate.

### Real contrasts

`--source real-contrast --contrasts contrasts.json` loads pairs built from real history (BEFORE
at an old pin, AFTER at the tip) and from model-written fixes, kept only when a blind jury said
BEFORE yes and AFTER no. Each side is re-located read-only under `--prepared-root` (old pins),
`--latest-root` (tips) or `--fixes-root` and built through the real triage and packet path with
the same span policy as injected pairs. Contrasts of one repository file are one independent
contrast; so are contrasts whose clean sides share one tip location. Held-out contrasts appear in
the held-out aggregate only. The ship gate is computed twice: pooled (`all`) and on real-contrast alone; direction
tables list real-contrast and injected rows apart. Labels are model labels, never gold. The real
run (26 candidate history pairs plus 2 shallow-module, 7 Opus-authored fixes, 70 blind items judged
by Opus, Sonnet and Haiku) produced 7 strict contrasts (6 exception-density, 1 shallow-module),
fewer than the 8 needed, so the gate stays `insufficient-data`. Method, counts and limits:
[contrasts.md](contrasts.md).

## Jurors

| `--juror` | what it is |
| --- | --- |
| `jev` (default) | the real packet builder, `createHttpJevClient` (at most 3 requests per ask: the first and two retries, each counted) and `verdictOf`, no cache. Needs `OPENROUTER_API_KEY`. |
| `claude-cli` | `claude -p --output-format json --model haiku` (change with `--model`), one item per call, through the shared runner `src/review/claude-cli.ts` (no tools, no MCP, no slash commands, `--safe-mode`, `--no-session-persistence`, an empty temp directory). The child sees an allow-list (`PATH HOME LANG TERM TMPDIR`, proxy and certificate variables, `CLAUDE_CONFIG_DIR`): no `OPENROUTER_API_KEY`, no `ANTHROPIC_*`. It uses the Claude Code login. Cost is the envelope's `total_cost_usd` when reported, else 0; a subscription login has no per-call charge but an API-billed login does. A usage limit or login failure ends the item at once. Retries twice with backoff (1s, 2s) on a failed call, never on a missing binary or a rejected login. The reported model and token usage are read from the JSON envelope and recorded per answer. The rubric id includes a hash of the system prompt and every question text, so a changed question breaks `--replay` rather than mixing. |

A packet whose unit did not fit is answered `uncertain` without a request, as the stage does, and
the answer is marked `truncated`. The optional `sweep` juror (Haiku sweep stage) is not built.

## Spend and failures

- The cap (`--max-usd`, default 2.00) is charged per request as the larger of the reported cost
  and a token-based estimate at the assumed prices; a response that reports neither is charged
  its worst case. A failed request is charged its worst case, and every client retry counts as a
  request. A run stops before the request whose worst case would pass the cap.
- A failure records only its error class (`http-401`, `rate-limit`, `missing-binary`, `auth`,
  `timeout`, `exit-N`, `no-verdict`, ...), never a message. After `--max-consecutive`
  (default 5) identical failures in a row the run stops, keeps what it has and exits non-zero
  with a message (a rejected key, a missing binary, a rate limit).
- With `--record`, the record file is rewritten after every run (atomically), so a stop or a
  crash leaves a readable file. `--resume` (with `--record`) continues from it: the juror, model,
  rubric, arm, preamble, k and item list must match; answered (item, run) pairs are not asked
  again and failed ones are retried.
- Record and metric files must be outside the git work tree; `--record` and `--json` paths
  inside it are rejected unless `--allow-in-repo`.

## Arms

- `--arm triage` (default): only `needs-model` items go to the model.
- `--arm force-all`: every item goes to the model.
- `--preamble on|off`: whether the question states the computed counts. This is an A/B; the
  loser is deleted later. Run both settings. Each record has one preamble, and direction is
  computed and reported for it alone; replay two records (`--replay off.json,on.json`) to see both
  and a per-kind agreement line.

Clean units are mostly exempt, so direction needs `force-all`. Under `triage` the report says
`insufficient-data` for the gate.

## Metrics

Per juror, kind and source (`all` rolls up everything except `routed-real`):

- Accuracy, precision and recall of the majority-of-k verdict against the labels, with Wilson
  intervals. `uncertain` is never correct. The unsure rate counts uncertain and unanswered items;
  items that were asked but never answered (a failure, a cap stop) stay in every denominator as
  `no answer`, and truncated items are counted in their own column.
- Stability: among items answered in all k runs and not truncated, the share whose k answers
  agree, the mean flip rate (1 minus the modal share) and, for Jev, the mean SD of `problem`.
  Failed or skipped items and truncated items (answered `uncertain` without a request) are
  excluded and counted in their own columns.
- Contrast direction: per contrast, mean score(violation) minus mean score(clean) (score is
  `problem`, or supports 1, uncertain 0.5, contradicts 0). A gap of at least `--min-delta`
  (default 0.1) decides right or wrong; a smaller gap counts only if the majority verdicts
  differ. Contrasts sharing a unit are one independent contrast (majority of its pairs). Reported
  per independent contrast: right, wrong, tie, an exact two-sided sign test and a Wilson interval,
  plus counts of shape-confounded and unanswered pairs left out.
- End to end: deterministic only (flag is positive; exempt and routed units are not flagged),
  model only, and triage then model (flag and exempt decided deterministically, routed units by
  the model majority, uncertain meaning not flagged). All three cover the same items; a unit the
  model never answered (for instance every non-routed unit under `triage`) is `no answer`.
- Spend: requests (retries included), failures by class, tokens, USD charged, elapsed time, asks
  skipped by the cap, and the model name the endpoint or CLI reported.

Each table is also given for routed items only, which is the ship-gate population.

## Ship gate

Stated before any data. The Jev stage stays for a kind only if, on routed items:

1. direction is right on at least 70% of independent contrasts;
2. stability is at least 80% of items at k/k agreement;
3. the unsure rate is at most 30%.

The verdict is `insufficient-data`, never `keep`, unless all of these hold:

- the record is a `jev` record of the `force-all` arm, made with `--preamble off` (a claude-cli
  record or a triage-arm record never gets the Jev verdict; a preamble-on record is reported but
  not gated);
- at least 8 independent contrasts have a routed violation side (shared units counted once,
  shape-confounded contrasts left out);
- every routed item has k answered runs, with zero cap skips, zero failed requests and no abort;
- k is at least 2, so stability can be measured.

A direction needs the mean-gap or verdict-difference rule above. Otherwise the ask-jev rows revert
to non-blocking. This is a computed verdict in the report (`keep`, `revert` or `insufficient-data`
per kind), not an automatic configuration change. "Both preambles agree" is reported as a
comparison line when two records are replayed together; it is not part of the verdict.

## Usage

```bash
# Plan only: item counts per band, packets, requests and worst-case cost. No client, no key.
bun scripts/aposd-model-harness.ts --dry-run [--source devised,injected] [--seeds h1,h2] [--show-packets]

# Haiku through the Claude Code CLI (your login; billed if it is API-billed)
bun scripts/aposd-model-harness.ts --juror claude-cli --model haiku --arm force-all \
  --record /tmp/haiku-on.json --json /tmp/haiku-on.metrics.json

# Jev through OpenRouter (never pass the key on the command line)
OPENROUTER_API_KEY=... bun scripts/aposd-model-harness.ts --juror jev --arm force-all \
  --preamble on --max-usd 2 --record /tmp/jev-on.json

# Recompute every metric offline from a record (rubric mismatch is an error)
bun scripts/aposd-model-harness.ts --replay /tmp/jev-on.json
```

Real and routed items (paths are explicit; nothing defaults into the data directory):

```bash
bun scripts/aposd-model-harness.ts --source real \
  --labels <labels.json> --key <key.json> --prepared-root <checkouts> [--include-holdout]
bun scripts/aposd-model-harness.ts --source routed-real --routed <labelled.json> \
  --prepared-root <checkouts> --arm force-all
```

Options: `--runs` (default 5), `--max-usd` (default 2.00), `--price-in` and `--price-out`
(assumed USD per million tokens, default 1 and 4), `--min-delta`, `--max-consecutive`,
`--manifest`, `--corpus`, `--fixtures`, `--seeds`, `--resume`, `--allow-in-repo`. Numbers must be
finite and positive, enums are checked, and an unknown flag is an error. The Decisions endpoint is
alpha and unpriced, so the worst case is a token upper bound at the assumed prices, not a quote.

## Running live on the owner's machine

1. Jev: export `OPENROUTER_API_KEY` in the shell (from the existing configuration). The script
   reads it from the environment only and never prints it or puts it in a record.
2. Haiku: be signed in to the `claude` CLI. No API key is needed or used.
3. Run `--dry-run` first and read the request count and worst case.
4. Run `force-all` once per preamble setting for each juror with `--record` (outside the
   repository), then `--replay` the records to produce the markdown summaries. The gate reads the
   Jev, preamble-off record.
