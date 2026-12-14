# Commit design-fix categoriser

Generated 2026-12-14; seed `commit-fix-1`. Research only: nothing here feeds scoring, no model is called, and the only network use is `git`.

**These categories are rule-derived and not human-validated.** They come from the trellis checker's own findings measured on the parent and child of each commit; no person has checked them. The synthetic gold set in the tests covers the unambiguous cases only; the examples below are for spot-checking, and the ambiguous commits are written as packets for a later model or human pass.

## What was drawn

238 commits were categorised: 119 refactoring-looking and 119 ordinary controls drawn from 21 of 26 repositories (survival-test repositories; commits of the last 24 months before each tip, single-parent, touching production `.py`, test-only commits excluded; target 13 per arm).

The refactoring-looking arm is chosen by diff structure (a class removed, at least 2 forwarders removed, or at least 2 handlers removed), not by message: 5 of 119 (4.2%) also match the simplifying-change keyword pattern, so a keyword search would have missed the rest. The control arm has none of those structures and no keyword, matched to the cases by repository and touched-file bucket.

## Category counts (why the commit changed design)

| category | refactoring-looking (n=119) | ordinary control (n=119) |
|---|---|---|
| shallow-module | 0 (0.0%) | 0 (0.0%) |
| pass-through-method | 4 (3.4%) | 0 (0.0%) |
| pass-through-variable | 2 (1.7%) | 1 (0.8%) |
| pass-through-class | 0 (0.0%) | 0 (0.0%) |
| exception-density | 0 (0.0%) | 0 (0.0%) |
| repeated-handler | 1 (0.8%) | 0 (0.0%) |
| no-design-problem | 106 (89.1%) | 115 (96.6%) |
| mixed | 0 (0.0%) | 0 (0.0%) |
| ambiguous | 6 (5.0%) | 3 (2.5%) |

Ambiguous commits: **9** of 238 (packets written when --packets is given).

## WHAT by WHY

Rows are the WHAT label (the input file's refactoring types when it gives them, else the cheap derived label); a commit with several labels counts in each row.

| WHAT label | pass-through-method | pass-through-variable | repeated-handler | no-design-problem | ambiguous |
|---|---|---|---|---|---|
| Extract Method | 0 | 1 | 0 | 14 | 1 |
| Inline Class | 0 | 0 | 0 | 3 | 0 |
| Inline Method | 2 | 2 | 0 | 43 | 2 |
| Move Class | 0 | 0 | 0 | 4 | 0 |
| Move File | 0 | 0 | 0 | 1 | 0 |
| Remove Parameter | 2 | 3 | 1 | 167 | 8 |
| Rename Class | 0 | 0 | 0 | 4 | 0 |
| Rename Method | 0 | 0 | 0 | 4 | 0 |

## Example commits for spot-checking

| repo | commit | subject | category | evidence |
|---|---|---|---|---|
| starlette | `27b6f4c0e9` | collect errors more reliably from websocket test client (#2814) | pass-through-method | pass-through-method improved. WHAT: Remove Parameter. pass-through-method: pass-through-method _notify_close is gone from starlette/testclient.py |
| fastapi | `2e7d3754cd` | ♻️ Refactor and simplify Pydantic v2 (and v1) compatibility internal utils (#148 | pass-through-method | pass-through-method improved. WHAT: Inline Method. pass-through-method: pass-through-method required is gone from fastapi/_compat/v2.py |
| black | `5342d2eeda` | Replace the blib2to3 tokenizer with pytokens (#4536) | pass-through-variable | pass-through-variable improved. WHAT: Inline Method, Remove Parameter. pass-through-variable: parse_file shrank 3 to 2; pass-through-variable: pass-through-variable tokenize is gone from src/blib2to3/pgen2/tokenize.py |
| black | `976bbe4863` | Remove unused code (#5614) | pass-through-variable | pass-through-variable improved. WHAT: Inline Method, Remove Parameter. pass-through-variable: pass-through-variable parse_file is gone from src/blib2to3/pgen2/driver.py |
| anyio | `920a072707` | Added support for using tokens to enter the event loop from foreign threads (#97 | repeated-handler | repeated-handler improved. WHAT: Remove Parameter. repeated-handler: repeated-handler handler:18714dc0dbd5 is gone from src/anyio/from_thread.py |
| starlette | `004250a3f2` | Inline `OpenTelemetryResponder` and document middleware parameters (#3522) | no-design-problem | no design finding of any kind was removed or improved. |
| dateutil | `0313a9e27c` | Add support for tzdata | no-design-problem | no design finding of any kind was removed or improved. WHAT: Inline Method, Remove Parameter. |
| sqlalchemy | `64ffacf862` | don't rewrite pyformat-like literal text as positional binds | ambiguous | evidence near the margin or conflicting for pass-through-method. WHAT: Inline Method, Remove Parameter. pass-through-method: is no longer a forwarder but still exists; pass-through-method: lib/sqlalchemy/sql/compiler.py  |
| click | `745464765a` | remove colorama | ambiguous | evidence near the margin or conflicting for exception-density. WHAT: Inline Method, Remove Parameter. exception-density: src/click/_compat.py: improvement inside the margin boundary zone |

## Draw per repository

| repository | eligible commits | read | refactoring-looking | control |
|---|---|---|---|---|
| click | 204 | 204 | 9 | 9 |
| requests | 47 | 47 | 0 | 0 |
| flask | 55 | 55 | 1 | 1 |
| rich | 125 | 125 | 2 | 2 |
| numpy | 737 | 584 | 13 | 13 |
| sqlalchemy | 560 | 346 | 13 | 13 |
| pydantic | 486 | 428 | 13 | 13 |
| attrs | 48 | 48 | 1 | 1 |
| jinja | 50 | 50 | 0 | 0 |
| packaging | 348 | 348 | 6 | 6 |
| dateutil | 49 | 49 | 5 | 5 |
| sniffio | 0 | 0 | 0 | 0 |
| httpx | 12 | 12 | 0 | 0 |
| httpcore | 32 | 32 | 1 | 1 |
| starlette | 207 | 207 | 4 | 4 |
| uvicorn | 138 | 138 | 1 | 1 |
| black | 343 | 343 | 3 | 3 |
| fastapi | 370 | 370 | 3 | 3 |
| pytest | 577 | 288 | 13 | 13 |
| werkzeug | 222 | 152 | 13 | 13 |
| urllib3 | 106 | 106 | 1 | 1 |
| tornado | 270 | 270 | 1 | 1 |
| pyyaml | 0 | 0 | 0 | 0 |
| anyio | 210 | 210 | 8 | 8 |
| tenacity | 59 | 59 | 3 | 3 |
| more-itertools | 345 | 345 | 5 | 5 |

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
