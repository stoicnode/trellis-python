# Commit design-fix categoriser

Generated 2026-12-14; seed `commit-fix-1`. Research only: nothing here feeds scoring, no model is called, and the only network use is `git`.

**These categories are rule-derived and not human-validated.** They come from the trellis checker's own findings measured on the parent and child of each commit; no person has checked them. The synthetic gold set in the tests covers the unambiguous cases only; the examples below are for spot-checking, and the ambiguous commits are written as packets for a later model or human pass.

## What was drawn

269 commits were categorised from 21 of 26 repositories (survival-test repositories; commits of the last 24 months before each tip, single-parent, touching production `.py`, test-only commits excluded; target 16 per arm per repository): 104 keyword, 104 control, 61 structural.

- **keyword**: the subject matches the survival test's simplifying-change keyword pattern. Chosen by the commit message alone; the rules never read it.
- **control**: no keyword match, matched to each keyword case on repository and touched-line-count bucket (1-10, 11-50, 51-200, 200+ lines added plus removed). 3 of 104 controls came from another size bucket because the repository had none left in the case's bucket; 0 keyword cases got no control.
- **structural**: no keyword, but the diff removes a class, at least 2 forwarders or at least 2 handlers. This arm is chosen by the same structure the rules credit, so it is circular as a test and is reported only as a coverage check (below), never compared with the control.

## Keyword versus control

A commit counts as **fixed** when the rules place it in one of the six design kinds or in `mixed`; `ambiguous` is not counted (the lenient row counts it).

| arm | fixed | rate | 95% Wilson interval |
|---|---|---|---|
| keyword (message) | 0 of 104 | 0.0% | 0.0% to 3.6% |
| control (no keyword) | 1 of 104 | 1.0% | 0.2% to 5.2% |

Keyword minus control: -1.0% (Newcombe 95% interval -5.2% to 2.7%); Fisher's exact two-sided p = 1.0000. Counting ambiguous commits as fixed: p = 0.3689, interval -8.6% to 2.0%.

**What this comparison can show.** The arms are chosen by signals the categoriser never reads: the keyword arm by the words of the commit message (which the rules ignore), the control by the absence of those words, matched on repository and touched-line-count bucket. So a clearly higher fixed rate among keyword commits is evidence that the rule outputs track something authors call simplification, and a similar rate would be evidence that they do not.

**What it cannot show.** It does not show that any single category is correct, and it is not precision or recall: no person labelled a commit. A message keyword is a noisy proxy for a design fix (many keyword commits are not design fixes, many design fixes carry no keyword), so a small difference says little and a large one does not validate the labels. Commits are pooled across repositories under per-repository quotas, the controls are matched but the test treats the arms as independent, and the rule outputs are themselves unvalidated.

## Category counts (why the commit changed design)

| category | keyword (message) (n=104) | control (no keyword) (n=104) | structural (coverage only) (n=61) |
|---|---|---|---|
| shallow-module | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| pass-through-method | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| pass-through-variable | 0 (0.0%) | 1 (1.0%) | 0 (0.0%) |
| pass-through-class | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| exception-density | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| repeated-handler | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| no-design-problem | 103 (99.0%) | 100 (96.2%) | 57 (93.4%) |
| mixed | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| ambiguous | 1 (1.0%) | 3 (2.9%) | 4 (6.6%) |

The structural column is a coverage check only (see above); do not read it against the control column.

Ambiguous commits: **8** of 269 (packets written when --packets is given).

## WHAT by WHY

Rows are the WHAT label (the input file's refactoring types when it gives them, else the cheap derived label); a commit with several labels counts in each row.

| WHAT label | no-design-problem | ambiguous |
|---|---|---|
| Extract Method | 14 | 0 |
| Inline Class | 6 | 0 |
| Inline Method | 32 | 2 |
| Move Class | 4 | 0 |
| Remove Parameter | 8 | 2 |
| Rename Class | 4 | 0 |
| Rename Method | 3 | 0 |

## Structural arm: coverage check

Whether the categoriser finds anything at all in commits that visibly remove a class, forwarders or handlers. It says nothing about precision, because these commits were chosen by the structure the rules credit.

| category | structural arm (n=61) |
|---|---|
| no-design-problem | 57 (93.4%) |
| ambiguous | 4 (6.6%) |

## Example commits for spot-checking

| repo | arm | commit | subject | category | evidence |
|---|---|---|---|---|---|
| black | control | `61cafcb874` | Remove unnecessary parentheses in unpacking targets (#3080) (#5416) | pass-through-variable | pass-through-variable improved. pass-through-variable: pass-through-variable visit_old_comp_for is gone from src/black/linegen.py |
| starlette | keyword | `004250a3f2` | Inline `OpenTelemetryResponder` and document middleware parameters (#3522) | no-design-problem | no design finding of any kind was removed or improved. WHAT: Inline Class. |
| more-itertools | keyword | `06f3181912` | Simplify nth_combination_with_replacement. Fix incorrect exception. | no-design-problem | no design finding of any kind was removed or improved. |
| werkzeug | keyword | `ad8533c647` | simplify form parsing customization | ambiguous | evidence near the margin or conflicting for pass-through-method. WHAT: Inline Method. pass-through-method: _get_file_stream is no longer a forwarder but still exists |
| sqlalchemy | control | `2bf968d4e9` | docs: document sequence arguments to any_ and all_ | ambiguous | evidence near the margin or conflicting for pass-through-method. pass-through-method: is no longer a forwarder but still exists |

## Draw per repository

| repository | eligible commits | read | keyword | control | controls from another size bucket | cases with no control | structural |
|---|---|---|---|---|---|---|---|
| click | 204 | 150 | 1 | 1 | 0 | 0 | 6 |
| requests | 47 | 47 | 0 | 0 | 0 | 0 | 0 |
| flask | 55 | 55 | 0 | 0 | 0 | 0 | 1 |
| rich | 125 | 118 | 7 | 7 | 0 | 0 | 2 |
| numpy | 737 | 150 | 16 | 16 | 1 | 0 | 3 |
| sqlalchemy | 560 | 150 | 8 | 8 | 0 | 0 | 5 |
| pydantic | 486 | 150 | 6 | 6 | 0 | 0 | 2 |
| attrs | 48 | 48 | 0 | 0 | 0 | 0 | 1 |
| jinja | 50 | 49 | 1 | 1 | 0 | 0 | 0 |
| packaging | 348 | 150 | 13 | 13 | 0 | 0 | 3 |
| dateutil | 49 | 49 | 0 | 0 | 0 | 0 | 5 |
| sniffio | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| httpx | 12 | 12 | 0 | 0 | 0 | 0 | 0 |
| httpcore | 32 | 32 | 0 | 0 | 0 | 0 | 1 |
| starlette | 207 | 150 | 1 | 1 | 0 | 0 | 1 |
| uvicorn | 138 | 137 | 1 | 1 | 0 | 0 | 1 |
| black | 343 | 150 | 7 | 7 | 0 | 0 | 2 |
| fastapi | 370 | 150 | 13 | 13 | 2 | 0 | 0 |
| pytest | 577 | 150 | 16 | 16 | 0 | 0 | 4 |
| werkzeug | 222 | 150 | 1 | 1 | 0 | 0 | 12 |
| urllib3 | 106 | 106 | 0 | 0 | 0 | 0 | 1 |
| tornado | 270 | 150 | 0 | 0 | 0 | 0 | 0 |
| pyyaml | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| anyio | 210 | 150 | 0 | 0 | 0 | 0 | 7 |
| tenacity | 59 | 56 | 3 | 3 | 0 | 0 | 3 |
| more-itertools | 345 | 150 | 10 | 10 | 0 | 0 | 1 |

## Repositories that failed

None.

## Design

### Categories

The WHY categories are the trellis checker's finding kinds: `shallow-module`, `pass-through-method`, `pass-through-variable`, `pass-through-class`, `exception-density` and `repeated-handler`, plus `no-design-problem` (pure rename, move, reformat or feature work), `mixed` and `ambiguous`. Existing refactoring tools and datasets (PyRef, Python RefactoringMiner, pyref2, ActRef) label what a refactoring did, never why; this tool adds the why next to a cheap what.

### Rules

1. For one commit, the parent and child versions of the touched production `.py` files are measured with the checker (triage records plus the four finding-only kinds). Per kind the report keeps findings before and after, removed, added, moved and uncertain.
2. A kind is **fixed** when a parent finding or unit is absent or materially improved in the child and no finding of the kind was added. The two triaged kinds (shallow-module, exception-density) go unit by unit through the survival test's design-fix categoriser, so its margin (`DESIGN_MARGIN`, 25%), near-margin zone, reformat guard, structure guard, count guard, Inline Class rule and handler-relocation guard apply unchanged. The finding-only kinds are matched by the analyzer's unit identity; a sized finding (forwarders in a class, functions sharing a handler, intermediates in a chain) counts as improved only when it shrinks by the same margin.
3. A removal is not a fix when the unit only moved or was renamed (same identity in another file, or the same body with its own name masked), when its file or class was deleted with no absorbing code (feature removal), or when handlers reappear in other files.
4. Overlap: when a specific kind is fixed in a file, the general kind fixed in the same file is the same change seen coarsely and is not counted (pass-through-class and pass-through-method over shallow-module, pass-through-variable over pass-through-method, repeated-handler over exception-density).
5. Decision: nothing fixed and nothing uncertain is `no-design-problem`; one kind fixed alone is that kind; two or more fixed is `mixed` (listing the kinds); anything uncertain, near the margin, or fixed beside a kind that got worse is `ambiguous`. Text identical up to whitespace and trailing commas, or an identical file under `git mv`, is `no-design-problem` before any metric is read.
6. WHAT labels are narrow textual rules (Inline Class, Inline Method, Remove Parameter, Rename Method, Rename Class, Extract Method, Move Class, Move File, Reformat); this is not a refactoring detector and a commit may carry none.

### Packets

Only `ambiguous` commits are written with `--packets` as JSON Lines: a yes/no question, the reason, the per-kind deltas and capped before and after text (60 lines, 3 files). The unit packet of the design-fix categoriser rides along when it produced the ambiguity. No model is called here.

### Input formats

Mined commits come from the survival repositories (manifest and extra manifest). `--actref <file>` reads an ActRef-style file, JSON (an array of rows, an object holding one, or JSON Lines) or CSV with a header. Column names are matched ignoring case and punctuation: repository from `repo`, `repository`, `repo_url`, `url`, `project`; commit from `commit`, `hash`, `sha`, `commit_hash`; optional labels from `refactoring_type`, `refactoring_types`, `refactorings`, `types`, `labels` (a list, or one string split on `;`, `|` or `,`). A repository is `owner/name` or an https GitHub URL; anything else, or a non-hex commit, rejects that row (counted in the report). ActRef itself is fetched by the operator and is not downloaded here.

### Limits

- Only the touched files are measured, so a cross-file effect on an untouched file (a caller, a base class) is invisible, and class-hierarchy facts see only the touched files.
- Commits touching more than 12 production files, or files over 300 kB, are skipped; test files are never measured.
- The overlap and ambiguity rules are judgement calls written before the run and not tuned on its output; the structural arm selector is regex-based and noisy by design (a class rename also removes a class name).
- The WHAT labels are cheap and incomplete; a missing label is not evidence that no refactoring happened.
- Python only, and only the findings the checker has; a design problem outside those kinds is `no-design-problem`.
