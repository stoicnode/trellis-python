# Commit-history survival test

Generated 2026-12-14; seed `survival-1`. Research only: nothing here feeds scoring.

Question: are units that triage flagged or routed to a model at an old pin more often gone or substantially changed at the latest default-branch checkout than matched unflagged units of the same repository? Gone-or-changed means removed, renamed or moved, merged or inlined, or substantially changed (normalised line Jaccard under 0.5 or a changed public set).

## Result

- **Independent estimate (the only one): one case per file, one control each**: 0.92 [0.37, 2.27] (b=11, c=12, p=1.000); the interval includes 1; 43 cases, control rate 55.8%, minimum detectable flagged rate 83.3%.

The next two rows are not independent and are context, not confirmation:

- Pooled over nested windows (the windows share files and cases): 1.45 [1.00, 2.12] (b=74, c=51, p=0.049); the lower bound prints as 1.00, borderline: do not read it as clearing 1; 113 cases, control rate 32.7%, minimum detectable flagged rate 51.0%.
- One case per file with every matched control (a case's controls are shared pairs): 1.42 [0.82, 2.50] (b=34, c=24, p=0.237); the interval includes 1; 43 cases, control rate 46.3%, minimum detectable flagged rate 75.4%.

The pooled effect depends on single repositories: its lower bound is 1.00, so removing any of 6 repositories lets the interval include 1. The two largest shifts: without numpy it is 1.05 [0.68, 1.62] (b=46, c=44, p=0.916); without tornado it is 1.22 [0.83, 1.80] (b=62, c=51, p=0.347). Removing werkzeug, pytest, pydantic, httpx also pushes the lower bound just below 1. See the leave-one-out table.

History of this test: the first run was the manifest pin alone (2.00 [0.43, 12.36] (b=6, c=3, p=0.508)), a null result. The additional windows and the 14 survival-only repositories were added after that result, so the pooled and cohort numbers are post-hoc and the window and repository choices were not fixed in advance.

Multiplicity: this report computes 52 slices (primary, cohort, window, window by cohort, per repository, one-per-file, leave-one-out) and corrects for none; at the 5% level about 2.6 would show p < 0.05 by chance if every effect were null. The cohort split, the window slices and the per-repository slices are EXPLORATORY and post-hoc.

26 repositories were tested, but only 12 contribute matched cases (the rest had no flagged unit with a control); 75 repository-windows, 113 matched cases in the pooled row, counted over nested windows (41 flagged units had no control and are not counted). The independent row uses 43 cases.

### Pooled (not independent)

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| all windows, all repositories | 45/113 = 39.8% [31.3%, 49.0%] | 90/275 = 32.7% [27.5%, 38.5%] | 1.45 [1.00, 2.12] (b=74, c=51, p=0.049) | 51.0% |

### Cohort split (EXPLORATORY, post-hoc)

Manifest repositories carry the original calibration pins; extra repositories were added after the first null result, with a reference commit three months before their tip. A difference between the cohorts is a lead, not a finding.

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| extra repositories | 18/32 = 56.3% [39.3%, 71.8%] | 19/65 = 29.2% [19.6%, 41.2%] | 3.11 [1.43, 7.49] (b=28, c=9, p=0.003) | 63.5% |
| manifest repositories | 27/81 = 33.3% [24.0%, 44.1%] | 71/210 = 33.8% [27.8%, 40.4%] | 1.10 [0.71, 1.71] (b=46, c=42, p=0.749) | 55.6% |

### One case per file (the longest window wins)

Only the `one control each` row is independent. The other rows keep every matched control, so a case contributes several pairs that share it.

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| one case per file, all | 23/43 = 53.5% [38.9%, 67.5%] | 50/108 = 46.3% [37.2%, 55.7%] | 1.42 [0.82, 2.50] (b=34, c=24, p=0.237) | 75.4% |
| one case per file, one control each | 23/43 = 53.5% [38.9%, 67.5%] | 24/43 = 55.8% [41.1%, 69.6%] | 0.92 [0.37, 2.27] (b=11, c=12, p=1.000) | 83.3% |
| one case per file, extra | 9/13 = 69.2% [42.4%, 87.3%] | 10/29 = 34.5% [19.9%, 52.7%] | 4.33 [1.19, 23.71] (b=13, c=3, p=0.021) | 85.9% |
| one case per file, manifest | 14/30 = 46.7% [30.2%, 63.9%] | 40/79 = 50.6% [39.8%, 61.4%] | 1.00 [0.52, 1.92] (b=21, c=21, p=1.000) | 83.9% |

### Leave one repository out

| left out | pooled odds ratio | clustered cases | clustered odds ratio |
| --- | --- | --- | --- |
| black | 1.51 [1.04, 2.21] (b=74, c=49, p=0.030) | 42 | 1.42 [0.82, 2.50] (b=34, c=24, p=0.237) |
| click | 1.68 [1.14, 2.50] (b=74, c=44, p=0.007) | 41 | 1.55 [0.88, 2.77] (b=34, c=22, p=0.141) |
| httpx | 1.43 [0.99, 2.09] (b=73, c=51, p=0.059) | 42 | 1.38 [0.79, 2.43] (b=33, c=24, p=0.289) |
| numpy | 1.05 [0.68, 1.62] (b=46, c=44, p=0.916) | 33 | 0.95 [0.49, 1.85] (b=20, c=21, p=1.000) |
| packaging | 1.45 [1.00, 2.12] (b=74, c=51, p=0.049) | 42 | 1.42 [0.82, 2.50] (b=34, c=24, p=0.237) |
| pydantic | 1.41 [0.97, 2.06] (b=72, c=51, p=0.071) | 42 | 1.42 [0.82, 2.50] (b=34, c=24, p=0.237) |
| pytest | 1.40 [0.95, 2.09] (b=66, c=47, p=0.090) | 39 | 1.41 [0.79, 2.55] (b=31, c=22, p=0.272) |
| requests | 1.45 [1.00, 2.12] (b=74, c=51, p=0.049) | 42 | 1.42 [0.82, 2.50] (b=34, c=24, p=0.237) |
| rich | 1.51 [1.04, 2.21] (b=74, c=49, p=0.030) | 40 | 1.48 [0.85, 2.63] (b=34, c=23, p=0.185) |
| sqlalchemy | 2.32 [1.43, 3.87] (b=58, c=25, p=0.000) | 31 | 3.00 [1.37, 7.25] (b=27, c=9, p=0.004) |
| tornado | 1.22 [0.83, 1.80] (b=62, c=51, p=0.347) | 41 | 1.21 [0.68, 2.17] (b=29, c=24, p=0.583) |
| werkzeug | 1.40 [0.95, 2.07] (b=67, c=48, p=0.093) | 38 | 1.30 [0.73, 2.35] (b=30, c=23, p=0.410) |

## Design-fixed outcome (second outcome; defined post hoc)

**Status.** This outcome was defined after the gone-or-changed results above came back null and inconclusive, so it is post hoc with respect to that history, and it is not pre-registered. The definition (rules, margin, tie handling and primary row) was written before the data run, but this is not independently verifiable from the history: the rules, the code and the results landed in one commit. The rules were then revised after a review of those first results (the triage band was removed from the verdict, the fixed rule gained guards against renames, file splits and reformatting, and the sensitivity and net rows below were added), so the final definition is not blind to the data. The gone-or-changed outcome and its numbers are unchanged.

Gone-or-changed is undirected churn: a reformat or an unrelated rewrite counts like a design fix. Design-fixed asks the directed question: did the unit's own rule metric move to the healthy side by at least a fixed margin (shallow-module: implementation per interface member, with the interface or decisions changed, or the class inlined into functions or an existing class; exception-density: handlers per module line, with the handler count itself down by the margin and the handlers not simply moved to another file). One definition is applied to flagged cases and to exempt controls, and the triage band is recorded as evidence but never enters the verdict. Evidence that conflicts or sits near the margin is `ambiguous` and gets a model packet (written to JSONL; no model is called here). Ambiguous units count as not fixed in the primary row; the ambiguous-dropped and ambiguous-counted-as-fixed rows bound that choice.

| slice | flagged design-fixed | control design-fixed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| independent: one case per file, one control each (PRIMARY) | 3/43 = 7.0% | 5/43 = 11.6% | 0.50 [0.05, 3.49] (b=2, c=4, p=0.688) | 37.3% |
| independent, baseline-matched: control in the worst quartile of its kind and repository | 2/26 = 7.7% | 1/26 = 3.8% | 2.00 [0.10, 117.99] (b=2, c=1, p=1.000) | 33.4% |
| independent, baseline-matched fallback: matched control nearest the flag boundary | 3/43 = 7.0% | 3/43 = 7.0% | 1.00 [0.13, 7.47] (b=3, c=3, p=1.000) | 30.2% |
| independent, ambiguous pairs dropped | 3/39 = 7.7% | 5/39 = 12.8% | 0.50 [0.05, 3.49] (b=2, c=4, p=0.688) | 40.5% |
| independent, ambiguous counted as fixed | 4/43 = 9.3% | 8/43 = 18.6% | 0.43 [0.07, 1.88] (b=3, c=7, p=0.344) | 46.6% |
| pooled over nested windows (not independent) | 6/113 = 5.3% | 13/275 = 4.7% | 1.00 [0.37, 2.68] (b=10, c=10, p=1.000) | 16.1% |
| independent, shallow-module only (exploratory) | 2/11 = 18.2% | 1/11 = 9.1% | inf [0.03, inf] (b=1, c=0, p=1.000) | 63.6% |
| independent, exception-density only (exploratory) | 1/32 = 3.1% | 4/32 = 12.5% | 0.25 [0.01, 2.53] (b=1, c=4, p=0.375) | 43.4% |

Interpretation: 6 discordant pairs (b=2, c=4) and a minimum detectable flagged rate of 37.3%; with fewer than 10 discordant pairs this row is uninformative, not evidence of no effect.

Ambiguous because the triage record vanished at the latest checkout, among the primary row's independent pairs: 0 flagged and 0 control units (counted as not fixed).

**Regression to the mean.** Flagged cases were selected for an extreme (unhealthy) metric value at the pin, while controls were matched on size and path depth only, not on the metric. Extreme units tend to move back toward the middle with no design change, so cases have more room to improve and controls more room to worsen; that favours the flagged arm in the fixed comparison, and the fixed and worsened counts below show whether the arms differ in that direction. Applying one definition to both arms makes the rule symmetric in form, not in effect: it does not remove this bias. The rows here are partial checks, not corrections. The baseline-matched rows compare each case with a control from the unhealthy end of its exempt group (or, in the fallback, nearest the flag boundary), and the net rows compare fixed minus worsened per arm, which regression to the mean alone would be expected to push in opposite directions for the two arms. Neither can show the effect is absent, and neither identifies a causal design effect.

Baseline-matched construction (deterministic, seed `survival-1`). The pin metric of every unit (depthRatio for shallow-module, handlers per module line for exception-density) is read as a badness, higher meaning worse. Within one repository window and kind, the worst quartile of exempt units starts at the nearest-rank 75th percentile of that badness. The strict row keeps the independent pairs whose paired control is strictly above it, in a group of at least 4 exempt units (26 of 43 pairs). A plain at-or-above rule would also have admitted 0 pairs only because their group is smaller than 4 and 1 only because the control ties the cutoff. That is fewer than 30 pairs, so the fallback row is also shown and is the one to read: it keeps every independent case and replaces its control with the one of the case's matched controls (up to three, within 25% size and the same depth) whose pin metric is nearest the flag boundary, taken as the healthiest pin metric among the flagged units of that kind and repository window; ties go to the seeded hash (43 pairs).

Directional net (fixed minus worsened) per arm over the same pairs. The sign test counts pairs where the flagged unit's net score (+1 fixed, -1 worsened, 0 otherwise) is higher or lower than its control's, ties dropped; fixed and worsened counts are shown side by side because a gain in one that is matched by a loss in the other is not a design effect.

| slice | flagged | control | pairs where flagged net is higher / lower / equal | sign-test p |
| --- | --- | --- | --- | --- |
| independent (PRIMARY pairs) | 3 fixed, 1 worsened, net +2 of 43 | 5 fixed, 2 worsened, net +3 of 43 | 4 / 5 / 34 | 1.000 |
| independent, baseline-matched fallback | 3 fixed, 1 worsened, net +2 of 43 | 3 fixed, 5 worsened, net -2 of 43 | 8 / 4 / 31 | 0.388 |

Category counts per arm (independent pairs, then every matched unit across nested windows):

| set | arm | units | fixed | worsened | unrelated-change | removed | unchanged | ambiguous |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| independent | flagged | 43 | 3 | 1 | 15 | 4 | 19 | 1 |
| independent | control | 43 | 5 | 2 | 10 | 8 | 15 | 3 |
| pooled | flagged | 113 | 6 | 3 | 27 | 9 | 65 | 3 |
| pooled | control | 275 | 13 | 23 | 45 | 23 | 161 | 10 |

Ambiguous: 4 of 86 independent units and 13 of 388 pooled units. Units whose triage record vanished at the latest checkout (an interface shrinking below the shallow-module minimum, a class made private) are ambiguous too: 0 flagged and 0 control independent units (0 flagged and 0 control pooled), of the ambiguous counts in the table above. Their packets are in `docs/research/aposd-evaluation/data/design-fix-packets.jsonl`.

## Per window (EXPLORATORY, post-hoc)

Window labels name how the old pin was chosen; the span is how far before the tip the pins actually sit, which differs by repository. The 3m window is the manifest pin itself, so its span is the pin's own age.

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| 24m (24.3-33.1 months before the tip), all | 23/41 = 56.1% [41.0%, 70.1%] | 49/103 = 47.6% [38.2%, 57.1%] | 1.48 [0.85, 2.63] (b=34, c=23, p=0.185) | 77.2% |
| 24m (24.3-33.1 months before the tip), extra | 9/12 = 75.0% [46.8%, 91.1%] | 9/26 = 34.6% [19.4%, 53.8%] | 6.50 [1.47, 59.33] (b=13, c=2, p=0.007) | 87.7% |
| 24m (24.3-33.1 months before the tip), manifest | 14/29 = 48.3% [31.4%, 65.6%] | 40/77 = 51.9% [41.0%, 62.7%] | 1.00 [0.52, 1.92] (b=21, c=21, p=1.000) | 85.4% |
| 12m (12.3-27.5 months before the tip), all | 17/40 = 42.5% [28.5%, 57.8%] | 32/96 = 33.3% [24.7%, 43.2%] | 1.38 [0.76, 2.55] (b=29, c=21, p=0.322) | 64.2% |
| 12m (12.3-27.5 months before the tip), extra | 7/12 = 58.3% [32.0%, 80.7%] | 6/23 = 26.1% [12.5%, 46.5%] | 3.33 [0.86, 18.85] (b=10, c=3, p=0.092) | 80.5% |
| 12m (12.3-27.5 months before the tip), manifest | 10/28 = 35.7% [20.7%, 54.2%] | 26/73 = 35.6% [25.6%, 47.1%] | 1.06 [0.52, 2.13] (b=19, c=18, p=1.000) | 72.2% |
| 3m (1.7-9.1 months before the tip), all | 5/32 = 15.6% [6.9%, 31.8%] | 9/76 = 11.8% [6.4%, 21.0%] | 1.57 [0.56, 4.78] (b=11, c=7, p=0.481) | 42.4% |
| 3m (1.7-9.1 months before the tip), extra | 2/8 = 25.0% [7.1%, 59.1%] | 4/16 = 25.0% [10.2%, 49.5%] | 1.25 [0.27, 6.30] (b=5, c=4, p=1.000) | 89.4% |
| 3m (1.7-9.1 months before the tip), manifest | 3/24 = 12.5% [4.3%, 31.0%] | 5/60 = 8.3% [3.6%, 18.1%] | 2.00 [0.43, 12.36] (b=6, c=3, p=0.508) | 42.8% |

## Per repository (EXPLORATORY, post-hoc; windows pooled)

| slice | flagged gone-or-changed | control gone-or-changed | conditional odds ratio (exact 95%) | min detectable flagged rate |
| --- | --- | --- | --- | --- |
| black | 2/3 = 66.7% [20.8%, 93.9%] | 4/4 = 100.0% [51.0%, 100.0%] | 0.00 [0.00, 5.32] (b=0, c=2, p=0.500) | n/a |
| click | 1/6 = 16.7% [3.0%, 56.4%] | 10/14 = 71.4% [45.4%, 88.3%] | 0.00 [0.00, 0.69] (b=0, c=7, p=0.016) | n/a |
| httpx | 1/3 = 33.3% [6.1%, 79.2%] | 2/5 = 40.0% [11.8%, 76.9%] | inf [0.03, inf] (b=1, c=0, p=1.000) | n/a |
| numpy | 16/25 = 64.0% [44.5%, 79.8%] | 21/68 = 30.9% [21.2%, 42.6%] | 4.00 [1.71, 10.85] (b=28, c=7, p=0.001) | 69.6% |
| packaging | 0/1 = 0.0% [0.0%, 79.3%] | 0/2 = 0.0% [0.0%, 65.8%] | n/a n/a (b=0, c=0, p=n/a) | n/a |
| pydantic | 3/3 = 100.0% [43.9%, 100.0%] | 7/9 = 77.8% [45.3%, 93.7%] | inf [0.19, inf] (b=2, c=0, p=0.500) | n/a |
| pytest | 4/8 = 50.0% [21.5%, 78.5%] | 7/20 = 35.0% [18.1%, 56.7%] | 2.00 [0.54, 9.08] (b=8, c=4, p=0.388) | 96.7% |
| requests | 0/3 = 0.0% [0.0%, 56.1%] | 0/3 = 0.0% [0.0%, 56.1%] | n/a n/a (b=0, c=0, p=n/a) | 92.6% |
| rich | 0/8 = 0.0% [0.0%, 32.4%] | 2/15 = 13.3% [3.7%, 37.9%] | 0.00 [0.00, 5.32] (b=0, c=2, p=0.500) | 78.1% |
| sqlalchemy | 7/35 = 20.0% [10.0%, 35.9%] | 31/99 = 31.3% [23.0%, 41.0%] | 0.62 [0.31, 1.19] (b=16, c=26, p=0.164) | 64.2% |
| tornado | 5/6 = 83.3% [43.6%, 97.0%] | 0/14 = 0.0% [0.0%, 21.5%] | inf [2.78, inf] (b=12, c=0, p=0.000) | 69.8% |
| werkzeug | 6/12 = 50.0% [25.4%, 74.6%] | 6/22 = 27.3% [13.2%, 48.2%] | 2.33 [0.53, 13.98] (b=7, c=3, p=0.344) | 81.6% |

## Mass-reformat detector

A repository-window is flagged when its control arm has at least 5 units, a gone-or-changed rate of at least 40.0%, and at least 2 times the control rate of the other repositories in the same window. A mass reformat, relayout or relicensing churns controls as readily as flagged units, so a spike means the repository's flagged-versus-control contrast reads churn rather than design rework.

| repository | window | control gone-or-changed | rate | other repos, same window | mass-reformat? |
| --- | --- | --- | --- | --- | --- |
| click | 24m (24.3-33.1 months before the tip) | 5/5 | 100.0% | 44.9% | SPIKE |
| click | 12m (12.3-27.5 months before the tip) | 4/4 | 100.0% | 30.4% |  |
| click | 3m (1.7-9.1 months before the tip) | 1/5 | 20.0% | 11.3% |  |
| requests | 24m (24.3-33.1 months before the tip) | 0/1 | 0.0% | 48.0% |  |
| requests | 12m (12.3-27.5 months before the tip) | 0/1 | 0.0% | 33.7% |  |
| requests | 3m (1.7-9.1 months before the tip) | 0/1 | 0.0% | 12.0% |  |
| rich | 24m (24.3-33.1 months before the tip) | 1/5 | 20.0% | 49.0% |  |
| rich | 12m (12.3-27.5 months before the tip) | 1/5 | 20.0% | 34.1% |  |
| rich | 3m (1.7-9.1 months before the tip) | 0/5 | 0.0% | 12.7% |  |
| numpy | 24m (24.3-33.1 months before the tip) | 11/27 | 40.7% | 50.0% |  |
| numpy | 12m (12.3-27.5 months before the tip) | 10/27 | 37.0% | 31.9% |  |
| numpy | 3m (1.7-9.1 months before the tip) | 0/14 | 0.0% | 14.5% |  |
| sqlalchemy | 24m (24.3-33.1 months before the tip) | 20/36 | 55.6% | 43.3% |  |
| sqlalchemy | 12m (12.3-27.5 months before the tip) | 9/33 | 27.3% | 36.5% |  |
| sqlalchemy | 3m (1.7-9.1 months before the tip) | 2/30 | 6.7% | 15.2% |  |
| pydantic | 24m (24.3-33.1 months before the tip) | 3/3 | 100.0% | 46.0% |  |
| pydantic | 12m (12.3-27.5 months before the tip) | 2/3 | 66.7% | 32.3% |  |
| pydantic | 3m (1.7-9.1 months before the tip) | 2/3 | 66.7% | 9.6% |  |
| packaging | 3m (1.7-9.1 months before the tip) | 0/2 | 0.0% | 12.2% |  |
| httpx | 24m (24.3-33.1 months before the tip) | 2/3 | 66.7% | 47.0% |  |
| httpx | 12m (12.3-27.5 months before the tip) | 0/1 | 0.0% | 33.7% |  |
| httpx | 3m (1.7-9.1 months before the tip) | 0/1 | 0.0% | 12.0% |  |
| black | 24m (24.3-33.1 months before the tip) | 1/1 | 100.0% | 47.1% |  |
| black | 12m (12.3-27.5 months before the tip) | 1/1 | 100.0% | 32.6% |  |
| black | 3m (1.7-9.1 months before the tip) | 2/2 | 100.0% | 9.5% |  |
| pytest | 24m (24.3-33.1 months before the tip) | 3/7 | 42.9% | 47.9% |  |
| pytest | 12m (12.3-27.5 months before the tip) | 3/8 | 37.5% | 33.0% |  |
| pytest | 3m (1.7-9.1 months before the tip) | 1/5 | 20.0% | 11.3% |  |
| werkzeug | 24m (24.3-33.1 months before the tip) | 3/10 | 30.0% | 49.5% |  |
| werkzeug | 12m (12.3-27.5 months before the tip) | 2/8 | 25.0% | 34.1% |  |
| werkzeug | 3m (1.7-9.1 months before the tip) | 1/4 | 25.0% | 11.1% |  |
| tornado | 24m (24.3-33.1 months before the tip) | 0/5 | 0.0% | 50.0% |  |
| tornado | 12m (12.3-27.5 months before the tip) | 0/5 | 0.0% | 35.2% |  |
| tornado | 3m (1.7-9.1 months before the tip) | 0/4 | 0.0% | 12.5% |  |

## ActRef-like signal

Commits between the old pin and the tip that touch the unit's file (for a class, also its lines) and whose subject or body matches the simplification keyword pattern. A hit is a lead to read, not a finding.

| slice | flagged ActRef-like | control ActRef-like |
| --- | --- | --- |
| all windows, all repositories | 17/113 = 15.0% | 49/275 = 17.8% |
| one case per file, all | 13/43 = 30.2% | 35/108 = 32.4% |

## Outcome counts by arm

| cohort | window | arm | removed | renamed | merged | changed | unchanged |
| --- | --- | --- | --- | --- | --- | --- | --- |
| extra | 12m (12.3-27.5 months before the tip) | flagged | 0 | 0 | 0 | 7 | 5 |
| extra | 12m (12.3-27.5 months before the tip) | control | 0 | 0 | 0 | 6 | 17 |
| extra | 24m (24.3-33.1 months before the tip) | flagged | 0 | 0 | 0 | 9 | 3 |
| extra | 24m (24.3-33.1 months before the tip) | control | 0 | 0 | 0 | 9 | 17 |
| extra | 3m (1.7-9.1 months before the tip) | flagged | 0 | 0 | 0 | 2 | 6 |
| extra | 3m (1.7-9.1 months before the tip) | control | 0 | 0 | 0 | 4 | 12 |
| manifest | 12m (12.3-27.5 months before the tip) | flagged | 4 | 0 | 0 | 6 | 18 |
| manifest | 12m (12.3-27.5 months before the tip) | control | 8 | 0 | 0 | 18 | 47 |
| manifest | 24m (24.3-33.1 months before the tip) | flagged | 4 | 0 | 0 | 10 | 15 |
| manifest | 24m (24.3-33.1 months before the tip) | control | 12 | 0 | 0 | 28 | 37 |
| manifest | 3m (1.7-9.1 months before the tip) | flagged | 1 | 0 | 0 | 2 | 21 |
| manifest | 3m (1.7-9.1 months before the tip) | control | 3 | 0 | 0 | 2 | 55 |

## Checkouts and commits

Each repository is one blobless clone under the work directory; old trees and the latest tree are exported from it with `git archive`. Latest is the commit pinned for each repository in the tips file (re-run with the same file for the same checkouts).

| repository | cohort | window | scope | old pin | latest | months elapsed | cases |
| --- | --- | --- | --- | --- | --- | --- | --- |
| click | manifest | 24m | src/click | 4a758f5c38 2024-09-01 | 656c391b60 2026-12-09 | 27.2 | 2 cases / 0 unmatched |
| click | manifest | 12m | src/click | 0890d467c3 2025-09-20 | 656c391b60 2026-12-09 | 14.6 | 2 cases / 0 unmatched |
| click | manifest | 3m | src/click | 3cbaa76b60 2026-09-21 | 656c391b60 2026-12-09 | 2.6 | 2 cases / 0 unmatched |
| requests | manifest | 24m | src/requests | 1ae6fc3137 2024-09-19 | 76dfda3dbb 2026-12-03 | 26.5 | 1 cases / 0 unmatched |
| requests | manifest | 12m | src/requests | 420d16bc7e 2025-09-09 | 76dfda3dbb 2026-12-03 | 14.8 | 1 cases / 0 unmatched |
| requests | manifest | 3m | src/requests | 611c6162cb 2026-09-21 | 76dfda3dbb 2026-12-03 | 2.4 | 1 cases / 0 unmatched |
| flask | manifest | 24m | src/flask | 2fec0b206c 2024-09-01 | 49943b5a94 2026-10-30 | 25.9 | 0 cases / 0 unmatched |
| flask | manifest | 12m | src/flask | 330123258e 2025-08-19 | 49943b5a94 2026-10-30 | 14.3 | 0 cases / 0 unmatched |
| flask | manifest | 3m | src/flask | d73fa1cdcb 2026-09-08 | 49943b5a94 2026-10-30 | 1.7 | 0 cases / 0 unmatched |
| rich | manifest | 24m | rich | 349042fd89 2024-05-01 | 3a109ccdff 2026-11-07 | 30.2 | 3 cases / 0 unmatched |
| rich | manifest | 12m | rich | 2b0234ee83 2025-06-21 | 3a109ccdff 2026-11-07 | 16.6 | 2 cases / 1 unmatched |
| rich | manifest | 3m | rich | 9d8f9a372c 2026-06-23 | 3a109ccdff 2026-11-07 | 4.5 | 3 cases / 0 unmatched |
| numpy | manifest | 24m | numpy | ff1c4e61b7 2024-09-21 | e3e07bf9b5 2026-12-13 | 26.7 | 10 cases / 2 unmatched |
| numpy | manifest | 12m | numpy | c8c3ea4464 2025-09-21 | e3e07bf9b5 2026-12-13 | 14.7 | 10 cases / 2 unmatched |
| numpy | manifest | 3m | numpy | 0714bda057 2026-09-22 | e3e07bf9b5 2026-12-13 | 2.7 | 5 cases / 6 unmatched |
| sqlalchemy | manifest | 24m | lib/sqlalchemy | a32b917a88 2024-09-19 | 9a038afe71 2026-12-10 | 26.7 | 12 cases / 0 unmatched |
| sqlalchemy | manifest | 12m | lib/sqlalchemy | fb3243475e 2025-09-20 | 9a038afe71 2026-12-10 | 14.6 | 12 cases / 0 unmatched |
| sqlalchemy | manifest | 3m | lib/sqlalchemy | 6e870776cb 2026-09-21 | 9a038afe71 2026-12-10 | 2.6 | 11 cases / 1 unmatched |
| pydantic | manifest | 24m | pydantic | 59a3de71c6 2024-09-17 | 2047a53f85 2026-12-13 | 26.8 | 1 cases / 0 unmatched |
| pydantic | manifest | 12m | pydantic | d13c8faccd 2025-09-16 | 2047a53f85 2026-12-13 | 14.9 | 1 cases / 0 unmatched |
| pydantic | manifest | 3m | pydantic | 915896d163 2026-09-18 | 2047a53f85 2026-12-13 | 2.8 | 1 cases / 0 unmatched |
| attrs | manifest | 24m | src | a8e24b0186 2024-08-29 | d58e3a2c63 2026-12-11 | 27.4 | 0 cases / 0 unmatched |
| attrs | manifest | 12m | src | 5d216e698d 2025-08-30 | d58e3a2c63 2026-12-11 | 15.4 | 0 cases / 0 unmatched |
| attrs | manifest | 3m | src | 8f76777632 2026-09-01 | d58e3a2c63 2026-12-11 | 3.3 | 0 cases / 0 unmatched |
| jinja | manifest | 24m | src/jinja2 | 7b48764688 2023-06-01 | 5ef70112a1 2025-06-14 | 24.4 | 0 cases / 0 unmatched |
| jinja | manifest | 12m | src/jinja2 | 9c6c319899 2024-06-03 | 5ef70112a1 2025-06-14 | 12.3 | 0 cases / 0 unmatched |
| jinja | manifest | 3m | src/jinja2 | 5ef70112a1 2025-06-14 | 5ef70112a1 2025-06-14 | 0.0 | pin equals latest: no elapsed window |
| packaging | manifest | 24m | src/packaging | c385b58c4d 2024-08-27 | a1527f8bed 2026-12-12 | 27.5 | 0 cases / 1 unmatched |
| packaging | manifest | 12m | src/packaging | e9b9d09ebc 2025-08-25 | a1527f8bed 2026-12-12 | 15.6 | 0 cases / 1 unmatched |
| packaging | manifest | 3m | src/packaging | 10590c194e 2026-09-02 | a1527f8bed 2026-12-12 | 3.3 | 1 cases / 0 unmatched |
| dateutil | manifest | 24m | src/dateutil | 1ae8077740 2024-03-01 | 261e291396 2026-11-17 | 32.6 | 0 cases / 2 unmatched |
| dateutil | manifest | 12m | src/dateutil | 35ed87a02a 2025-04-05 | 261e291396 2026-11-17 | 19.4 | 0 cases / 2 unmatched |
| dateutil | manifest | 3m | src/dateutil | 48bd1af97e 2026-05-19 | 261e291396 2026-11-17 | 6.0 | 0 cases / 2 unmatched |
| sniffio | manifest | 24m | sniffio | a1cc1692f5 2024-02-25 | 6996e05d9b 2026-03-06 | 24.3 | 0 cases / 0 unmatched |
| sniffio | manifest | 3m | sniffio | 6996e05d9b 2026-03-06 | 6996e05d9b 2026-03-06 | 0.0 | pin equals latest: no elapsed window |
| httpx | extra | 24m | httpx | 77cb36f181 2024-02-22 | e347fb5e93 2026-11-26 | 33.1 | 1 cases / 1 unmatched |
| httpx | extra | 12m | httpx | e70d0b08c9 2025-02-14 | e347fb5e93 2026-11-26 | 21.4 | 1 cases / 0 unmatched |
| httpx | extra | 3m | httpx | b5addb64f0 2026-02-23 | e347fb5e93 2026-11-26 | 9.1 | 1 cases / 0 unmatched |
| httpcore | extra | 24m | httpcore | e313e971b9 2023-04-19 | 10a658221d 2025-10-13 | 29.8 | 0 cases / 0 unmatched |
| httpcore | extra | 12m | httpcore | 39b756f07d 2024-04-10 | 10a658221d 2025-10-13 | 18.1 | 0 cases / 0 unmatched |
| httpcore | extra | 3m | httpcore | 98209758cc 2025-04-24 | 10a658221d 2025-10-13 | 5.6 | 0 cases / 2 unmatched |
| starlette | extra | 24m | starlette | c78c9aac17 2024-08-10 | 3b1f01ec1e 2026-12-02 | 27.7 | 0 cases / 0 unmatched |
| starlette | extra | 12m | starlette | cb8f84f528 2025-08-24 | 3b1f01ec1e 2026-12-02 | 15.3 | 0 cases / 0 unmatched |
| starlette | extra | 3m | starlette | 39fd0ffac2 2026-08-30 | 3b1f01ec1e 2026-12-02 | 3.1 | 0 cases / 0 unmatched |
| uvicorn | extra | 24m | uvicorn | 47304d9ae7 2024-08-20 | e6a0beeff6 2026-12-12 | 27.7 | 0 cases / 0 unmatched |
| uvicorn | extra | 12m | uvicorn | 896661c189 2025-09-10 | e6a0beeff6 2026-12-12 | 15.0 | 0 cases / 0 unmatched |
| uvicorn | extra | 3m | uvicorn | f1a1bff7be 2026-09-12 | e6a0beeff6 2026-12-12 | 3.0 | 0 cases / 0 unmatched |
| black | extra | 24m | src | ac28187bf4 2024-08-26 | 6afc958c25 2026-12-09 | 27.4 | 1 cases / 0 unmatched |
| black | extra | 12m | src | 0cf39efdbc 2025-09-02 | 6afc958c25 2026-12-09 | 15.2 | 1 cases / 0 unmatched |
| black | extra | 3m | src | 20622e1259 2026-09-03 | 6afc958c25 2026-12-09 | 3.2 | 1 cases / 0 unmatched |
| fastapi | extra | 24m | fastapi | b203d7a15f 2024-09-01 | a11076c7e2 2026-12-11 | 27.3 | 0 cases / 0 unmatched |
| fastapi | extra | 12m | fastapi | 3e2dbf9169 2025-08-31 | a11076c7e2 2026-12-11 | 15.3 | 0 cases / 0 unmatched |
| fastapi | extra | 3m | fastapi | 50113da16f 2026-09-01 | a11076c7e2 2026-12-11 | 3.3 | 0 cases / 1 unmatched |
| pytest | extra | 24m | src/_pytest | 9515dfa58a 2024-09-10 | 25a8658c90 2026-12-13 | 27.1 | 3 cases / 4 unmatched |
| pytest | extra | 12m | src/_pytest | d2d57e3d7f 2025-09-11 | 25a8658c90 2026-12-13 | 15.0 | 3 cases / 3 unmatched |
| pytest | extra | 3m | src/_pytest | ff42276a55 2026-09-13 | 25a8658c90 2026-12-13 | 3.0 | 2 cases / 3 unmatched |
| werkzeug | extra | 24m | src/werkzeug | 9e050f7750 2024-07-14 | 0f43c6ebd4 2026-11-09 | 27.9 | 5 cases / 1 unmatched |
| werkzeug | extra | 12m | src/werkzeug | 504a8c4fbd 2025-06-12 | 0f43c6ebd4 2026-11-09 | 16.9 | 5 cases / 1 unmatched |
| werkzeug | extra | 3m | src/werkzeug | b24c8ec7b0 2026-07-30 | 0f43c6ebd4 2026-11-09 | 3.4 | 2 cases / 0 unmatched |
| urllib3 | extra | 24m | src/urllib3 | abbfbcb1dd 2024-08-29 | 90afd7d87c 2026-12-02 | 27.1 | 0 cases / 0 unmatched |
| urllib3 | extra | 12m | src/urllib3 | 62c9d1b0a4 2025-08-28 | 90afd7d87c 2026-12-02 | 15.1 | 0 cases / 0 unmatched |
| urllib3 | extra | 3m | src/urllib3 | 546f5d2419 2026-09-01 | 90afd7d87c 2026-12-02 | 3.0 | 0 cases / 0 unmatched |
| tornado | extra | 24m | tornado | 1f8b2d78fe 2024-07-26 | 3e051be75c 2026-12-09 | 28.5 | 2 cases / 1 unmatched |
| tornado | extra | 12m | tornado | 5f41931e63 2025-08-05 | 3e051be75c 2026-12-09 | 16.1 | 2 cases / 1 unmatched |
| tornado | extra | 3m | tornado | 0096f2897c 2026-08-07 | 3e051be75c 2026-12-09 | 4.1 | 2 cases / 1 unmatched |
| pyyaml | extra | 24m | yaml | a2d19c0234 2024-06-10 | 29d7735966 2026-11-20 | 29.3 | 0 cases / 0 unmatched |
| pyyaml | extra | 12m | yaml | 69c141adcf 2024-08-06 | 29d7735966 2026-11-20 | 27.5 | 0 cases / 0 unmatched |
| pyyaml | extra | 3m | yaml | 34a9bf8235 2026-06-17 | 29d7735966 2026-11-20 | 5.1 | 0 cases / 0 unmatched |
| anyio | extra | 24m | src/anyio | 41647f4ba7 2024-09-05 | ab0a88f80c 2026-12-07 | 27.0 | 0 cases / 0 unmatched |
| anyio | extra | 12m | src/anyio | 72b5e29806 2025-09-06 | ab0a88f80c 2026-12-07 | 15.0 | 0 cases / 0 unmatched |
| anyio | extra | 3m | src/anyio | 5c570abd27 2026-09-06 | ab0a88f80c 2026-12-07 | 3.0 | 0 cases / 1 unmatched |
| tenacity | extra | 24m | tenacity | 7fbaf4d519 2024-08-26 | 72a0d432ff 2026-12-01 | 27.2 | 0 cases / 0 unmatched |
| tenacity | extra | 12m | tenacity | eed7d785e6 2025-06-27 | 72a0d432ff 2026-12-01 | 17.2 | 0 cases / 0 unmatched |
| tenacity | extra | 3m | tenacity | 3e58094d3b 2026-09-01 | 72a0d432ff 2026-12-01 | 3.0 | 0 cases / 0 unmatched |
| more-itertools | extra | 24m | more_itertools | 4998a25737 2024-09-05 | a54fa18cd4 2026-12-10 | 27.1 | 0 cases / 0 unmatched |
| more-itertools | extra | 12m | more_itertools | 8c1a6ef241 2025-09-02 | a54fa18cd4 2026-12-10 | 15.3 | 0 cases / 0 unmatched |
| more-itertools | extra | 3m | more_itertools | 9ed3dbb0ae 2026-09-10 | a54fa18cd4 2026-12-10 | 3.0 | 0 cases / 1 unmatched |

## Failures and exclusions

Fetch failures: none.

Excluded windows:

- jinja@3m: pin equals latest: no elapsed window
- sniffio@3m: pin equals latest: no elapsed window

Windows whose old pin was the same commit as an earlier window's, run once:

- sniffio (sniffio) 12m = 24m

## Power and what this can show

With 43 independent cases (one per file, one control each) and a control rate of 55.8%, a two-sample comparison at 80% power and 5% significance distinguishes a flagged rate of about 83.3% or higher; the pooled row, which counts nested windows, reaches 51.0% only by double counting. An odds-ratio interval that includes 1 is uninformative at that power, not evidence of no effect; an interval above 1 is an association between a flag and later rework, not evidence the flagged code is bad, and it does not replace labels.

## Method notes

- Units, controls and outcome classes are as in the single-window test: eligible top-level classes (shallow-module) and production modules (exception-density) from the triage records at the old pin; controls are exempt units of the same repository and kind (modules need a function-level handler), within 25% sloc and the same path depth, up to three per case, drawn without replacement by seeded hash.
- Windows: the manifest pin is the reference commit; the 24m and 12m old pins are the newest commit on the default branch at or before the reference date minus 24 and 12 months; 3m is the manifest pin itself. Survival-only repositories use the commit three months before the tip as the reference. Every window ends at the default-branch tip of one clone, so the months to the tip exceed the label; the span in each window name is the observed range.
- Odds ratio: over case-control pairs, caseOnly/controlOnly discordant counts with a Clopper-Pearson interval on the discordant share. Pairs that share a case, and cases that share a file or recur in nested windows, are not independent; only the one-per-file, one-control-each row is an independent estimate, and the leave-one-repository-out rows show how much a single repository carries.
- Survival-only repositories come from `corpus/python-calibration/survival-extra-manifest.json`; they are read in place for this analysis, are their own cohort in every table, and are never part of the gold benchmark tune or held-out sets.
- Triage runs on the old tree with the same reader as at the manifest pin; no model runs anywhere.
