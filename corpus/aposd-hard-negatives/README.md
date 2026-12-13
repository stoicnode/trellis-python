# aposd-hard-negatives: justified look-alikes for two APOSD rules

Forty self-contained Python files, all labelled `negative`, written to sit in
the **needs-model** band of deterministic triage while being good design:

- `shallow-module/` (ids `hn-sm-01` .. `hn-sm-20`): thin classes whose
  methods are mostly one to three lines, where each method still hides
  something callers would otherwise have to know (a unit or type
  translation, an invariant, a lock, a cache, a key or token format, a
  tenant or path confinement, a protocol or framing rule, a narrowed view of
  a much wider client).
- `exception-density/` (ids `hn-ed-01` .. `hn-ed-20`): modules with several
  exception classes, raise sites or handlers, where each one is needed:
  callers react to the exceptions differently, retries follow distinct
  policies, failures are aggregated at one boundary, translation happens in
  one place, or untrusted input has no safe normalisation.

They complement the main corpus in `..` (whose negatives mostly land in the
exempt band): these test whether the model stage rejects a candidate that
the counts cannot clear.

## Provenance

Authored by Claude Opus (an Anthropic model) in one session, December 2026,
for the trellis APOSD research spike. The Anthropic models on the labelling
jury share a model family with the author, so agreement between that jury
and these labels is weaker evidence than agreement from an unrelated
reviewer; treat jury confirmation of these files accordingly.

The files were revised until triage routed them to the model band (see
below). That makes the set adversarial to the current triage thresholds by
construction: it says nothing about how often such code occurs in real
repositories.

## Conventions

Same as `../README.md`: every file compiles with `python -m py_compile`;
imports of fictional packages (`greenhouse.hw`, `flagsvc`, `acquirer`,
`.store`, ...) are never executed; files are 20 to 76 lines. `labels.json`
uses the same schema (`id`, `kind`, `file`, `label`, `difficulty`, `unit`,
`cross`, `rationale`), and the same scoring units: the named class for
`shallow-module`, the whole module for `exception-density`. The exemption
policies of the main corpus apply; none of these files relies on an
exemption (no records, protocols or interface conformers as the unit), so
every one is negative on merit.

`difficulty` is `hard` for all forty under the main corpus's definition
(a one-line-method or dense/raising negative whose surface points the wrong
way). `cross` is `negative` where the file holds something the other rule
scores (a `try`/`raise` in `hn-sm-12` and `hn-sm-14`; a scoreable class in
`hn-ed-01`, `07`, `11`, `12`, `16`, `17`, `19`) and `n/a` elsewhere.

## Triage bands at authoring time

`bun scripts/aposd-devised-score.ts corpus/aposd-hard-negatives`
(its expected column assumes every negative is exempt, so every row prints
`DIVERGES`; that is the point of the set):

| kind | flag | needs-model | exempt |
| --- | --- | --- | --- |
| shallow-module | 0 | 20 (M1 15, M1+M3 4, M3 1) | 0 |
| exception-density | 0 | 20 (N3 14, N4 3, N2 3) | 0 |

No M2 or N1 cases are included; the band mix leans on M1 and N3.
