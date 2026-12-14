# Commit design-fix categoriser

Generated 2026-01-02; seed `seed-1`. Research only: nothing here feeds scoring, no model is called, and the only network use is `git`.

**These categories are rule-derived and not human-validated.** They come from the trellis checker's own findings measured on the parent and child of each commit; no person has checked them. The synthetic gold set in the tests covers the unambiguous cases only; the examples below are for spot-checking, and the ambiguous commits are written as packets for a later model or human pass.

## What was drawn

22 commits were categorised from 2 of 2 repositories (survival-test repositories; commits of the last 24 months before the pinned tips, single-parent, touching production `.py`, test-only commits excluded; target 5 per arm per repository): 10 keyword, 10 control, 2 structural.

- **keyword**: the subject matches the survival test's simplifying-change keyword pattern. Chosen by the commit message alone; the rules never read it.
- **control**: no keyword match, matched to each keyword case on repository and touched-line-count bucket (1-10, 11-50, 51-200, 200+ lines added plus removed). 1 of 10 controls came from another size bucket because the repository had none left in the case's bucket; 0 keyword cases got no control.
- **structural**: no keyword, but the diff removes a class, at least 2 forwarders or at least 2 handlers. This arm is chosen by the same structure the rules credit, so it is circular as a test and is reported only as a coverage check (below), never compared with the control.

## Keyword versus control

A commit counts as **fixed** when the rules place it in one of the six design kinds or in `mixed`; `ambiguous` is not counted (the lenient row counts it).

| arm | fixed | rate | 95% Wilson interval |
|---|---|---|---|
| keyword (message) | 4 of 10 | 40.0% | 16.8% to 68.7% |
| control (no keyword) | 1 of 10 | 10.0% | 1.8% to 40.4% |

Keyword minus control: 30.0% (Newcombe 95% interval -8.2% to 59.9%); Fisher's exact two-sided p = 0.3034. Counting ambiguous commits as fixed: p = 0.3498, interval -10.7% to 60.0%.

**What this comparison can show.** The arms are chosen by signals the categoriser never reads: the keyword arm by the words of the commit message (which the rules ignore), the control by the absence of those words, matched on repository and touched-line-count bucket. So a clearly higher fixed rate among keyword commits is evidence that the rule outputs track something authors call simplification, and a similar rate would count against that.

**What it cannot show.** It does not show that any single category is correct, and it is not precision or recall: no person labelled a commit. A message keyword is a noisy proxy for a design fix (many keyword commits are not design fixes, many design fixes carry no keyword), so a small difference says little and a large one does not validate the labels. Commits are pooled across repositories under per-repository quotas, the controls are matched but the test treats the arms as independent, and the rule outputs are themselves unvalidated.

## Category counts (why the commit changed design)

| category | keyword (message) (n=10) | control (no keyword) (n=10) | structural (coverage only) (n=2) |
|---|---|---|---|
| shallow-module | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| pass-through-method | 4 (40.0%) | 0 (0.0%) | 0 (0.0%) |
| pass-through-variable | 0 (0.0%) | 1 (10.0%) | 0 (0.0%) |
| pass-through-class | 0 (0.0%) | 0 (0.0%) | 1 (50.0%) |
| exception-density | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| repeated-handler | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| no-design-problem | 5 (50.0%) | 8 (80.0%) | 1 (50.0%) |
| mixed | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| ambiguous | 1 (10.0%) | 1 (10.0%) | 0 (0.0%) |

The structural column is a coverage check only (see above); do not read it against the control column.

Ambiguous commits: **2** of 22 (packets written when --packets is given).

## WHAT by WHY

Rows are the WHAT label (the input file's refactoring types when it gives them, else the cheap derived label); a commit with several labels counts in each row.

| WHAT label | pass-through-method | pass-through-class | no-design-problem |
|---|---|---|---|
| Inline Class | 0 | 1 | 0 |
| Inline Method | 4 | 0 | 0 |
| Move File | 0 | 0 | 8 |

## Structural arm: coverage check

Whether the categoriser finds anything at all in commits that visibly remove a class, forwarders or handlers. It says nothing about precision, because these commits were chosen by the structure the rules credit.

| category | structural arm (n=2) |
|---|---|
| pass-through-class | 1 (50.0%) |
| no-design-problem | 1 (50.0%) |

## Example commits for spot-checking

| repo | arm | commit | subject | category | evidence |
|---|---|---|---|---|---|
| flask | keyword | `0000000000` | commit 1 \| with a pipe | pass-through-method | pass-through-method reason. WHAT: Inline Method. |
| click | keyword | `0000000000` | commit 2 \| with a pipe | pass-through-method | pass-through-method reason. WHAT: Inline Method. |
| flask | control | `0000000000` | commit 11 \| with a pipe | pass-through-variable | pass-through-variable reason. |
| flask | structural | `0000000000` | commit 21 \| with a pipe | pass-through-class | pass-through-class reason. WHAT: Inline Class. |
| click | keyword | `0000000000` | commit 6 \| with a pipe | no-design-problem | no-design-problem reason. |
| flask | keyword | `0000000000` | commit 7 \| with a pipe | no-design-problem | no-design-problem reason. |
| flask | keyword | `0000000000` | commit 5 \| with a pipe | ambiguous | ambiguous reason. |
| click | control | `0000000000` | commit 20 \| with a pipe | ambiguous | ambiguous reason. |

## Draw per repository

| repository | eligible commits | read | keyword | control | controls from another size bucket | cases with no control | structural |
|---|---|---|---|---|---|---|---|
| click | 40 | 30 | 6 | 6 | 1 | 0 | 1 |
| flask | 10 | 10 | 4 | 4 | 0 | 0 | 1 |

## Repositories that failed

- gone: clone failed

## Design

### Categories

The WHY categories are the trellis checker's finding kinds: `shallow-module`, `pass-through-method`, `pass-through-variable`, `pass-through-class`, `exception-density` and `repeated-handler`, plus `no-design-problem` (pure rename, move, reformat or feature work), `mixed` and `ambiguous`. Existing refactoring tools and datasets (PyRef, Python RefactoringMiner, pyref2, ActRef) label what a refactoring did, never why; this tool adds the why next to a cheap what.

### Rules

1. For one commit, the parent and child versions of the touched production `.py` files are measured with the checker (triage records plus the four finding-only kinds). Per kind the report keeps findings before and after, removed, added, moved and uncertain.
2. A kind is **fixed** when a parent finding or unit is absent or materially improved in the child and no finding of the kind was added. The two triaged kinds (shallow-module, exception-density) go unit by unit through the survival test's design-fix categoriser, so its margin (`DESIGN_MARGIN`, 25%), near-margin zone, reformat guard, structure guard, count guard, Inline Class rule and handler-relocation guard apply unchanged. The finding-only kinds are matched by the analyzer's unit identity; a sized finding (forwarders in a class, functions sharing a handler, intermediates in a chain) counts as improved only when it shrinks by the same margin. Whatever vanished must also have been absorbed: when the defs a finding is about no longer exist, the finding counts only if their callers survive and now make at least as many calls (the calls were rewired), or another file holds their body; deleting the code, its callers, or both is a removal, not a design fix, and is skipped.
3. A removal is not a fix when the unit only moved or was renamed (same identity in another file, or the same body with its own name masked), when its file or class was deleted with no absorbing code (feature removal), or when handlers reappear in other files.
3a. Four more removals are not fixes, all found by a human diff-read of the first ActRef run. (i) Code that merely became a comment: when at least 60% of the code lines lost from a finding's lines (or a unit's module) reappear as comment text in the child, it is a removal, whatever the handler or forwarder count says. (ii) A renamed callee: a child finding with the same file, forwarded parameters, arity and size as a vanished pass-through-method or pass-through-variable finding is that finding persisting, not a fix and not an added one. (iii) Added behaviour is not depth: a shallow class counts as fixed only when its interface shrank, or the lines it gained were already in the parent elsewhere (absorbed); new methods or new lines with an interface that did not shrink are `unrelated-change`. (iv) Exception density: handlers must have fallen (a ratio helped by added non-handler code is not a fix), and when the functions that held the removed handlers are gone, the same rewired-or-absorbed test as for findings applies, so deleting bare-except loaders with no consolidating code is a removal.
4. Overlap: when a specific kind is fixed in a file, the general kind fixed in the same file is the same change seen coarsely and is not counted (pass-through-class and pass-through-method over shallow-module, pass-through-variable over pass-through-method, repeated-handler over exception-density).
5. Decision: nothing fixed and nothing uncertain is `no-design-problem`; one kind fixed alone is that kind; two or more fixed is `mixed` (listing the kinds); anything uncertain, near the margin, or fixed beside a kind that got worse is `ambiguous`. Text identical up to whitespace and trailing commas, or an identical file under `git mv`, is `no-design-problem` before any metric is read.
6. WHAT labels are narrow textual rules (Inline Class, Inline Method, Remove Parameter, Rename Method, Rename Class, Extract Method, Move Class, Move File, Reformat); this is not a refactoring detector and a commit may carry none.

### Packets

Only `ambiguous` commits are written with `--packets` as JSON Lines: a yes/no question, the reason, the per-kind deltas and capped before and after text (60 lines, 3 files). The unit packet of the design-fix categoriser rides along when it produced the ambiguity. No model is called here.

### Input formats

Mined commits come from the survival repositories (manifest and extra manifest). `--actref <file>` reads an ActRef-style file, JSON (an array of rows, an object holding one, or JSON Lines) or CSV with a header; `--actref-only` reads nothing else (no survival repository is cloned or mined, and the report omits the keyword, control, structural and per-repository sections). The real ActRef CSV has the columns `sha, refactoring_type, url, match_type`: only rows whose `match_type` is TP or FN are labels (FP rows are wrong detections and are counted as ignored; any other `match_type`, a row whose field count differs from the header, or an unterminated quote stops the run with the row number), the repository is the repository part of the `url` (a GitHub commit URL), the commit is `sha` even when the URL's hash differs (counted and noted in the report), and a commit's rows are merged into one entry. Column names are matched ignoring case and punctuation: repository from `repo`, `repository`, `repo_url`, `url`, `project`; commit from `commit`, `hash`, `sha`, `commit_hash`; optional labels from `refactoring_type`, `refactoring_types`, `refactorings`, `types`, `labels` (a list, or one string split on `;`, `|` or `,`). A repository is `owner/name` or an https GitHub URL; anything else, or a non-hex commit, rejects that row (counted in the report). ActRef itself is fetched by the operator and is not downloaded here.

### Limits

- Only the touched files are measured, so a cross-file effect on an untouched file (a caller, a base class) is invisible, and class-hierarchy facts see only the touched files.
- Commits touching more than 12 production files, or files over 300 kB, are skipped; test files are never measured. An ActRef run counts every skipped commit by reason (touches only test files, touches no Python file, touches more than 12 production files, commit not in the clone, repository could not be cloned) in its own report section.
- The overlap and ambiguity rules are judgement calls written before the run and not tuned on its output; the structural arm selector is regex-based and noisy by design (a class rename also removes a class name), which is why that arm is a coverage check and never a comparison group.
- The WHAT labels are cheap and incomplete; a missing label is not evidence that no refactoring happened.
- Python only, and only the findings the checker has; a design problem outside those kinds is `no-design-problem`.
