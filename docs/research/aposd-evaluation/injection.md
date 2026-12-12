# APOSD violation injection: detector self-check

Research only. Nothing here feeds `trellis audit` or scoring, and no model is involved.

## What it measures

A self-check of four APOSD detectors on known positives: does the detector still flag a unit built
to sit at its thresholds? The headline figure is the **self-check pass rate**, not recall. It is a
pass by construction, because the injected shapes are chosen to meet the detector's rules, so it
guards against regressions and says nothing about how often real violations are found.
`src/research/violation-injectors.ts` adds one violation to a Python file, mechanically:

| Kind | Injection |
| --- | --- |
| `aposd.pass-through-method` | rename a public method to `_<name>_impl` and put a forwarder with the same signature in its place (see skip rules). |
| `aposd.pass-through-class` | append `<Name>Facade` forwarding 3 to 5 (seeded) public methods of a class. The wrapped object is stored as `self._inner` or, as a seeded variant, public `self.inner`. Facade signatures drop annotations and default to `None`. |
| `aposd.pass-through-variable` | append a chain of 2, 3 or 4 (seeded) intermediates that only pass `ctx` down to a function that reads it. |
| `aposd.repeated-handler` | append 3 to 5 (seeded) functions with the same `except OSError as exc:` body of 2 or 3 statements; one variant calls a `log()` helper that is appended with them. |

Appended code goes before the last top-level `if __name__ == "__main__":` statement, located from the
parse tree (guard-looking text in a docstring is ignored). Each injector returns
`{ source, kind, line, endLine }` or null when there is no suitable site, the file does not parse, or
re-parsing the output does not show the expected function or class at `line`. Picks and shape
variation are deterministic per seed (seeded sha256 order).

### Behaviour preservation and skip rules

Additive edits (the three appended kinds) do not change existing code. The method rename is guarded
by skip rules, and the result is likely, not proven, behaviour-preserving. A method is skipped when:

- it is documented (has a docstring), or any default is not a literal or a plain name;
- its body calls `self.<name>(`, or mentions `stacklevel`, `_getframe`, `inspect.` or `currentframe`;
- its class has a metaclass or a `Protocol`/`ABC`/abstract/interface-like base;
- the source mentions `.<name>` not preceded by `self` or `super()`, or a bare `<name>` appears in
  the class body;
- it is decorated, private, dunder, async, a stub, already a forwarder, or its name is repeated in
  the file.

### Running a trial

`scripts/aposd-injection-recall.ts` copies each package to a temp dir (symlinks are copied as
symlinks; `.git`, `.venv`, `node_modules`, `__pycache__` and `.tox` path segments are skipped),
injects, and runs the real detectors. It never writes through a symlink or outside the temp copy:
every target is `lstat`ed and `realpath`ed first, and a symlinked or escaping file is skipped. The
temp copy is what gets modified; the original package is not.

With a test command, the package tests run before injecting. A failing baseline is reported on
stderr as `baseline-failed` for every kind of that package and the script exits non-zero. After
injecting, tests run again (an injection that breaks them is `invalid` and not counted), and a canary
(`raise RuntimeError("canary")` appended to the target file in a scratch copy) must make the tests
fail; if it does not, the tests cannot see that file and its sites are reported as unverified.
"Tests pass" therefore only confirms what the tests cover and import. The test command runs with
only `PATH`, `HOME` (the temp dir), `LANG` and `PYTHONDONTWRITEBYTECODE`, and its whole process group
is killed after 120 s.

A detection counts only if the finding is new (absent before injection) and lies inside the injected
lines `[line, endLine]` (repeated handlers: at least 3 member handlers inside them).

### Counting

Repeats that produce the same injection (kind, file, line, injected source) are one site. The table
shows raw `trials` and distinct `sites`; the pass rate is `detected of sites distinct sites`
(`k of n distinct sites`), and the 95% Wilson interval from `gold-metrics.ts` is computed over
distinct sites only, so repeated seeds cannot narrow it.

```bash
bun scripts/aposd-injection-recall.ts --fixtures corpus/aposd-injection-fixtures --repeats 3
# pinned repositories (copied; tests do NOT run unless a command is given):
bun scripts/aposd-injection-recall.ts --prepared-root <dir> [--test-command "pytest -x -q"]
```

Options: `--seed`, `--repeats N` (positive integer; more seeds, more sites), `--kinds k,k` (known
kinds only), `--test-command` (non-empty), `--json out.json`. The default test command is
`python3 -B -m unittest discover`. With `--prepared-root` and no `--test-command` no project code
runs, and the table says those counts are unverified.

Exit status is non-zero when any trial is `missed`, `invalid` or `baseline-failed`, or when no site
was counted; each such trial is printed to stderr and the headline reports the invalid count.
`no-site` is printed but does not fail the run.

## What it must not be used for

- Not precision. Injection says nothing about false positives; use the gold set for that.
- Not thresholds or calibration. The shapes are built to meet the detector, so tuning a threshold to
  raise the pass rate would only fit the generator.
- Not recall on real code. It is a regression check: a detector that stops flagging its own injected
  case has broken.

## Known limits

- Fixtures are 3 tiny class-based packages; with `--repeats 3` each kind has 6 to 9 distinct sites,
  so the Wilson interval is wide (roughly 60% to 100% when all are detected).
- Pass-through-method renames are not propagated to `self.<name>(` call sites; the forwarder keeps
  the public name.
- Test files are never injected into; only production-classified Python files are.
