# APOSD violation injection: detector recall

Research only. Nothing here feeds `trellis audit` or scoring, and no model is involved.

## What it measures

Recall of four APOSD detectors on known positives. `src/research/violation-injectors.ts` adds one
violation to a Python file, mechanically and behaviour-preservingly (additive, or rename plus a
forwarding twin):

| Kind | Injection |
| --- | --- |
| `aposd.pass-through-method` | rename a public, undecorated, non-dunder method with a real body to `_<name>_impl`; put a forwarder with the same signature (defaults, keyword-only, `*args`, `**kwargs`) in its place. Call sites keep calling the public name, which now forwards, so behaviour is unchanged. |
| `aposd.pass-through-class` | append `<Name>Facade` forwarding up to 5 public methods of a class (3 or more needed) to `self._inner`. Facade signatures drop annotations and default to `None` so the appended code cannot fail at import. |
| `aposd.pass-through-variable` | append `_inject_a/b/c/d`, a chain that only passes `ctx` down and reads it in the last function. |
| `aposd.repeated-handler` | append three functions with the same two-statement `except OSError as exc:` body. |

Appended code goes before a trailing `if __name__ == "__main__":` block. Each injector returns
`{ source, kind, line }`, or null when there is no suitable site (or the file does not parse). Picks
are deterministic per seed (seeded sha256 order).

`scripts/aposd-injection-recall.ts` copies each package to a temp dir, runs its tests before
injecting (a failing baseline skips the package), injects, runs the tests again, then runs the real
detectors. An injection whose tests fail afterwards is reported as `invalid` and is not counted.
Recall is `detected / (injected and valid)` with a Wilson interval from `gold-metrics.ts`.

```bash
bun scripts/aposd-injection-recall.ts --fixtures corpus/aposd-injection-fixtures --repeats 3
# pinned repositories (copied, never modified; tests do NOT run unless a command is given):
bun scripts/aposd-injection-recall.ts --prepared-root <dir> [--test-command "pytest -x -q"]
```

Options: `--seed`, `--repeats N` (more seeds, more injection sites), `--kinds k,k`, `--json out.json`.
The default test command is `python3 -B -m unittest discover`. With `--prepared-root` and no
`--test-command` no project code runs, and the table says its counts are unverified.

## What it must not be used for

- Not precision. Injection says nothing about false positives; use the gold set for that.
- Not thresholds or calibration. Injected shapes are the canonical textbook forms, so they are far
  easier to detect than real violations. A recall figure here is an upper bound, and tuning a
  threshold to raise it would only fit the generator.
- Not an estimate of recall on real code. It is a regression check: a detector that stops flagging
  its own injected case has broken.

## Known limits

- Fixtures are 3 tiny class-based packages; with `--repeats 3` each kind has about 9 trials, so the
  Wilson interval is wide (about 70% to 100% when all are detected).
- Pass-through-method renames are not propagated to `self.<name>(` call sites; leaving them on the
  forwarder is always behaviour-preserving, which is what the injector requires.
- Test files are never injected into; only production-classified Python files are.
