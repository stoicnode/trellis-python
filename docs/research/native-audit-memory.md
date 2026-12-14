# Native audit memory and report overhead (trellis-92b4)

Measured 2026-12-13/14 on macOS arm64 (10 cores, 16 GB), Bun 1.3.14. Target:
[actualbudget/actual](https://github.com/actualbudget/actual) at `1fe588c`,
1,450 TypeScript files, 11,206 functions, 6 MiB of source. Command:
`/usr/bin/time -l bun src/cli/main.ts audit <repo> --out report.json`.
Nothing here changes retention behavior. It records measurements and proposals.

## Whole audit

| Measure | Value |
|---|---|
| Peak memory footprint | 1,198 to 1,240 MiB (six runs) |
| Peak resident set | 896 to 1,192 MiB |
| Wall time | 3.2 s at a load average of about 5 on 10 cores (6.7 to 16.7 s in earlier, busier runs) |
| Report, pretty JSON | 4.0 MiB (2.8 MiB compact), 1,251 findings |

For comparison, the issue recorded Warren (1,603 files, 23,092 functions) at
1,624 MiB and a 36.1 MB pretty report. That figure is peak resident set, a different
measure from the footprint above. Warren was not re-measured.

## What is retained

Live heap (`bun:jsc` `heapStats`, after a forced collection) between stages:

| Stage | Live heap |
|---|---|
| Start | 22 MiB |
| After discovery | 23 MiB |
| After parse | 317 MiB |
| After all analyzers | 333 MiB |
| After safeguards and assembly | 336 MiB |
| Pretty JSON string held | 353 MiB |

- **The shared parse is almost all of the retained memory**, about 50 bytes of
  heap per byte of source.
- **Report validation and serialization are small.** A second schema parse of the
  report added 1 MiB, terminal plus Markdown rendering 1 MiB, the pretty JSON
  string 16 MiB. Schema copies and serialization are not worth changing for memory.
- **Clone context and analyzer results** together add about 16 MiB of retained heap.

Holding only one part of the inventory, over a 12 MiB baseline:

| Held | Heap |
|---|---|
| Source text | about 1 MiB over baseline |
| Trellis source files after parse | 280 to 300 MiB |
| Plain `ts.createSourceFile` of the same text, walked with `forEachChild` | 144 MiB |
| The same, walked with `getChildren` | 294 MiB |

`node.getChildren()` creates token and `SyntaxList` nodes and caches them on the
tree. `src/syntax/functions.ts` calls it over every node while building the
function inventory, so every later stage carries a tree about twice the size of
the parsed one.

## Where the peak comes from

Each analyzer run alone after the parse, in its own process (median of three):

| Run | Peak footprint |
|---|---|
| Parse only | 611 MiB |
| Complexity | 641 MiB |
| Documentation | 679 MiB |
| Executable scopes | 815 MiB |
| Dependency graph | 880 MiB |
| Duplication | 964 MiB |

The peak is transient allocation on top of the retained tree, mostly in
duplication and the dependency graph. The whole audit peaks higher than any
single analyzer, so memory from earlier stages is still resident when later ones
run. The peaks do not add, and collector timing was not isolated.

## Experiment: `forEachChild` in the function inventory

In a throwaway copy, both `getChildren` walks in `src/syntax/functions.ts` were
replaced with `forEachChild`. The report was identical apart from the `run`
block.

| Measure | Before | After |
|---|---|---|
| Parse-only footprint | 606 to 618 MiB | 444 MiB (one run) |
| Whole-audit footprint, alternating runs | 1,222 to 1,240 MiB | 1,063 to 1,184 MiB (four runs) |

The saving after parse is about 170 MiB. The whole-audit saving is smaller and
noisier, about 3 to 14 percent, because the duplication tokenizer
(`src/metrics/duplication.ts`) and `clone-semantics.ts` call `getChildren` again.

## Proposals, in order

1. Build the function inventory and `walkOwnNodes` with `forEachChild`. This
   needs a check that no analyzer depends on visiting tokens or JSDoc nodes
   through these walks, plus golden reports on the calibration corpus. One
   repository giving an identical report is not that check.
2. Tokenize for duplication without caching nodes on the shared tree: use the
   TypeScript scanner, or parse a private tree per file and drop it after
   tokenizing. The second costs parse time. Token identity and clone results
   must be unchanged. Not yet measured.
3. Profile the dependency graph's transient allocation (about 270 MiB over
   parse) before proposing anything for it.
4. Leave report schema validation and serialization as they are.

Complete clone group membership, offline no-write behavior and scoring are
unaffected by these proposals.

## Suggested memory target

On this workload, a peak footprint budget of 1.4 GiB would catch a regression of
about 15 percent. If proposals 1 and 2 land, re-measure and lower it. The
existing 1 GiB budget for auditing trellis itself does not cover workspaces of
this size.
