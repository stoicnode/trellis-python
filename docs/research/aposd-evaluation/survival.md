# Commit-history survival test

Generated 2026-12-13; seed `survival-1`. Research only: nothing here feeds scoring.

Question: are units that triage flagged or routed to a model at the pin more often gone or substantially changed at a later checkout than matched unflagged units of the same repository? Gone-or-changed means removed, renamed or moved, merged or inlined, or substantially changed (normalised line Jaccard under 0.5 or a changed public set).

## Result

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| pooled | 3/25 = 12.0% [4.2%, 30.0%] | 5/62 = 8.1% [3.5%, 17.5%] | 2.00 [0.43, 12.36] (b=6, c=3, p=0.508) | 41.6% |
| shallow-module | 0/7 = 0.0% [0.0%, 35.4%] | 0/15 = 0.0% [0.0%, 20.4%] | n/a n/a (b=0, c=0, p=n/a) | 64.2% |
| exception-density | 3/18 = 16.7% [5.8%, 39.2%] | 5/47 = 10.6% [4.6%, 22.6%] | 2.00 [0.43, 12.36] (b=6, c=3, p=0.508) | 52.7% |
| band flag only (sanity arm) | 0/1 = 0.0% [0.0%, 79.3%] | 1/3 = 33.3% [6.1%, 79.2%] | 0.00 [0.00, 39.00] (b=0, c=1, p=1.000) | n/a |
| band needs-model only | 3/24 = 12.5% [4.3%, 31.0%] | 4/59 = 6.8% [2.7%, 16.2%] | 3.00 [0.54, 30.39] (b=6, c=2, p=0.289) | 40.3% |

25 matched cases in 25 files; 8 flagged units had no control and are not in the table. Units in one file are not independent, so the clustered sensitivity row keeps one case per file:

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| pooled, one case per file | 3/25 = 12.0% [4.2%, 30.0%] | 5/62 = 8.1% [3.5%, 17.5%] | 2.00 [0.43, 12.36] (b=6, c=3, p=0.508) | 41.6% |

## Per repository

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| click | 0/2 = 0.0% [0.0%, 65.8%] | 1/5 = 20.0% [3.6%, 62.4%] | 0.00 [0.00, 39.00] (b=0, c=1, p=1.000) | n/a |
| requests | 0/1 = 0.0% [0.0%, 79.3%] | 0/1 = 0.0% [0.0%, 79.3%] | n/a n/a (b=0, c=0, p=n/a) | n/a |
| flask | 0/0 = n/a [0.0%, 100.0%] | 0/0 = n/a [0.0%, 100.0%] | n/a n/a (b=0, c=0, p=n/a) | n/a |
| rich | 0/3 = 0.0% [0.0%, 56.1%] | 0/5 = 0.0% [0.0%, 43.4%] | n/a n/a (b=0, c=0, p=n/a) | 92.6% |
| numpy | 1/5 = 20.0% [3.6%, 62.4%] | 0/14 = 0.0% [0.0%, 21.5%] | inf [0.19, inf] (b=2, c=0, p=0.500) | 76.3% |
| sqlalchemy | 1/12 = 8.3% [1.5%, 35.4%] | 2/32 = 6.3% [1.7%, 20.1%] | 1.50 [0.17, 17.96] (b=3, c=2, p=1.000) | 56.9% |
| pydantic | 1/1 = 100.0% [20.7%, 100.0%] | 2/3 = 66.7% [20.8%, 93.9%] | inf [0.03, inf] (b=1, c=0, p=1.000) | n/a |
| attrs | 0/0 = n/a [0.0%, 100.0%] | 0/0 = n/a [0.0%, 100.0%] | n/a n/a (b=0, c=0, p=n/a) | n/a |
| packaging | 0/1 = 0.0% [0.0%, 79.3%] | 0/2 = 0.0% [0.0%, 65.8%] | n/a n/a (b=0, c=0, p=n/a) | n/a |
| dateutil | 0/0 = n/a [0.0%, 100.0%] | 0/0 = n/a [0.0%, 100.0%] | n/a n/a (b=0, c=0, p=n/a) | n/a |

Outcome counts by arm:

| repository | arm | removed | renamed | merged | changed | unchanged |
| --- | --- | --- | --- | --- | --- | --- |
| click | flagged | 0 | 0 | 0 | 0 | 2 |
| click | control | 1 | 0 | 0 | 0 | 4 |
| requests | flagged | 0 | 0 | 0 | 0 | 1 |
| requests | control | 0 | 0 | 0 | 0 | 1 |
| flask | flagged | 0 | 0 | 0 | 0 | 0 |
| flask | control | 0 | 0 | 0 | 0 | 0 |
| rich | flagged | 0 | 0 | 0 | 0 | 3 |
| rich | control | 0 | 0 | 0 | 0 | 5 |
| numpy | flagged | 0 | 0 | 0 | 1 | 4 |
| numpy | control | 0 | 0 | 0 | 0 | 14 |
| sqlalchemy | flagged | 0 | 0 | 0 | 1 | 11 |
| sqlalchemy | control | 0 | 0 | 0 | 2 | 30 |
| pydantic | flagged | 1 | 0 | 0 | 0 | 0 |
| pydantic | control | 2 | 0 | 0 | 0 | 1 |
| attrs | flagged | 0 | 0 | 0 | 0 | 0 |
| attrs | control | 0 | 0 | 0 | 0 | 0 |
| packaging | flagged | 0 | 0 | 0 | 0 | 1 |
| packaging | control | 0 | 0 | 0 | 0 | 2 |
| dateutil | flagged | 0 | 0 | 0 | 0 | 0 |
| dateutil | control | 0 | 0 | 0 | 0 | 0 |

## ActRef-like signal

Commits in the window that touch the unit's file (for a class, also its lines as located at the tip by `git log -L`; a class already gone at the tip keeps its file-level hits) and whose subject or body matches the simplification pattern. The pattern is a keyword filter, so a hit is a lead to read, not a finding.

| slice | flagged ActRef-like | control ActRef-like |
| --- | --- | --- |
| pooled | 0/25 = 0.0% [0.0%, 13.3%] | 1/62 = 1.6% [0.3%, 8.6%] |
| shallow-module | 0/7 = 0.0% [0.0%, 35.4%] | 0/15 = 0.0% [0.0%, 20.4%] |
| exception-density | 0/18 = 0.0% [0.0%, 17.6%] | 1/47 = 2.1% [0.4%, 11.1%] |
| band flag only (sanity arm) | 0/1 = 0.0% [0.0%, 79.3%] | 0/3 = 0.0% [0.0%, 56.1%] |
| band needs-model only | 0/24 = 0.0% [0.0%, 13.8%] | 1/59 = 1.7% [0.3%, 9.0%] |

History per repository:

- click: deepened to 656c391b60
- requests: deepened to 76dfda3dbb
- flask: deepened to 49943b5a94
- rich: deepened to 3a109ccdff
- numpy: deepened to 6f2fae69dd
- sqlalchemy: deepened to 9a038afe71
- pydantic: deepened to fbe42e1286
- attrs: deepened to d58e3a2c63
- packaging: deepened to a1527f8bed
- dateutil: deepened to 261e291396

Every hit:

- control `packaging:exception-density:_parser.py:module` 20d631af92 perf(parser): parse ordinary marker items in one match (#1494)

## Excluded repositories

- jinja: pin equals latest: no elapsed window
- sniffio: pin equals latest: no elapsed window

## Power and what this can show

The window is about three months and the base rate of rework is low, so only very large effects are detectable. With 25 matched cases and a control rate of 8.1%, a two-sample comparison at 80% power and 5% significance can only distinguish a flagged rate of about 41.6% or higher. An interval that includes 1 for the odds ratio is therefore uninformative, not evidence of no effect. A spike in the control arm would indicate mass reformatting rather than design rework.

This test can show an association between a flag and near-term rework, in direction only. It cannot show that flagged code is bad, cannot estimate precision, and does not replace labels; it is the second leg that the promotion bar asks for beside them.

## Method notes

- Units: eligible top-level classes (shallow-module) and production modules (exception-density) from the triage records at the pin. Controls are exempt units of the same repository and kind (modules need a function-level handler), within 25% sloc and the same path depth, up to three per case, drawn without replacement by seeded hash.
- Odds ratio: over case-control pairs, caseOnly/controlOnly discordant counts with a Clopper-Pearson interval on the discordant share. Pairs that share a case are not independent; the clustered row is the safer reading.
- Order of outcome classification: a unit whose owner is gone is renamed if the file maps in `git diff -M` or the class name occurs once elsewhere, then merged if 60% of its normalised lines appear in one other file, otherwise removed.
- Checkouts: `/tmp/latest/<repo>` are depth-1 clones of the default branch; history comes from a separate temp clone deepened with `git fetch --shallow-since`.
- Fetching the latest checkouts: `git clone --depth 1 <manifest remote> <latest-root>/<id>` for each repository; the manifest holds the remote and the pin. The history clone is fetched separately at run time, so its tip can be a few commits newer than the latest checkout that outcomes are read from.
- Repositories where the pin equals the latest checkout have no window and are excluded, not counted as survivors.
