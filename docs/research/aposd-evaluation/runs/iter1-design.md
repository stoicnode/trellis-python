# APOSD detector iteration 1 of 5: design

Scope: three kinds, chosen by tune false-positive count: `aposd.shallow-module` (17 FP),
`aposd.pass-through-class` (15 FP), `aposd.repeated-handler` (8 FP). That is 40 of the 55 tune FPs.
`aposd.exception-density` (9 FP, 0 TP) is deliberately left for iteration 2 (notes at the end).

Everything stays deterministic and offline: only syntax facts already produced by the Lezer parse,
plus one new boolean handler fact and one name set on `ClassIndex`.

Evidence base: `docs/research/aposd-evaluation/runs/iter0-baseline.json` `tuneItems` only, with the
current detectors' facts recomputed for those items on the 8 tuning checkouts (attrs, dateutil,
flask, jinja, packaging, pydantic, rich, sqlalchemy). No held-out item or checkout was read.

Expected tune result after this iteration:

| Kind | Baseline TP / FP / FN | Expected TP / FP / FN | Precision | Recall |
| --- | --- | --- | --- | --- |
| pass-through-class | 5 / 15 / 1 | 5 / 1 / 1 | 0.25 -> 0.83 | 0.83 -> 0.83 |
| repeated-handler | 4 / 8 / 1 | 4 / 0 / 1 | 0.33 -> 1.00 | 0.80 -> 0.80 |
| shallow-module | 0 / 17 / 0 | 0 / 0 / 0 | 0 -> n/a (no flags on labelled items) | n/a |

---

## 0. Prerequisite: the scorer must read repeated-handler flags from findings

`src/research/gold-candidates.ts` `tryCandidates` does NOT consult the detector for
`aposd.repeated-handler`: it recomputes `isFlagged = functions >= APOSD_THRESHOLDS.repeatedHandlerFunctions`
from its own grouping. Any detector change to this kind is therefore invisible to the benchmark
until this is fixed. Fix it without changing candidate ids:

- In `repositoryCandidates`, build
  `handlerLines = new Set<string>()` holding `` `${f.path}\0${m.startLine}` `` for every
  `aposd.repeated-handler` finding `f` and every entry `m` of `f.facts.members`
  (`members` is already `{startLine, endLine}[]`).
- Add `handlerFlagged: (line: number) => boolean` to `FileContext`
  (`handlerLines.has(`${file.path}\0${line}`)`).
- In `tryCandidates` keep the grouping, the `functions < 2` candidate cut and the `make(...)` call
  exactly as they are (ids are `first member line` of the old bodyKey group and must not move), and
  replace the threshold line with
  `const isFlagged = members.some((m) => ctx.handlerFlagged(m.span.start));`.
- Remove the now unused `APOSD_THRESHOLDS` import there if nothing else uses it.

Sanity check before touching the detector: with only this change, re-scoring must reproduce
`iter0-baseline.json` exactly (same tp/fp/fn for every kind). Do that first.

---

## 1. `aposd.pass-through-class`: require one shared `self.<attr>` delegate

### What separates TP from FP (tune)

All 5 flagged-yes items forward at least 3 public methods to ONE `self.<attr>` delegate:

| candidateId (prefix) | forwarders / public | dominant self-attribute delegate |
| --- | --- | --- |
| `rich:rich/containers.py:66` (Lines) | 3 / 4 | 3 to `self._lines` |
| `sqlalchemy:lib/sqlalchemy/ext/asyncio/session.py:214` (AsyncSession) | 12 / 67 | 9 to `self._proxied` |
| `sqlalchemy:lib/sqlalchemy/ext/asyncio/scoping.py:131` | 32 / 62 | 30 to `self._proxied` |
| `sqlalchemy:lib/sqlalchemy/util/queue.py:237` (AsyncAdaptedQueue) | 3 / 7 | 3 to `self._queue` |
| `sqlalchemy:lib/sqlalchemy/orm/scoping.py:158` (scoped_session) | 32 / 68 | 30 to `self._proxied` |

14 of the 15 flagged-no items have no such delegate. They are flagged today only by the
"3 or more forwarders of any kind" clause or the "2 and half the methods" clause:

- Forwarding to the class's OWN methods (`delegateKind: "other"`, delegate `self`): alias/dispatch
  tables, not wrappers. `sql/compiler.py:7703` (17x `self.visit_X`), `dialects/oracle/base.py:1127`,
  `dialects/mssql/base.py:1677`, `dialects/postgresql/base.py:3079`, `dialects/postgresql/base.py:2137`
  (6x `self._assert_pg_ts_ext`), `ext/hybrid.py:1389` (4x `self._copy`), `orm/session.py:1472`,
  `pydantic/json_schema.py:223` (6x `self._common_*_schema`).
- Forwarding to builtins as plain functions: `ext/instrumentation.py:223` (`setattr`/`delattr`).
- Self-attribute delegates, but fewer than 3 to any one of them: `sql/sqltypes.py:2694` (2 to
  `self._string`), `engine/default.py:260` (1), `sql/schema.py:331` (1), `pydantic/type_adapter.py:69`
  (2 to `self.serializer`, 1 to `self.validator`), `jinja2/compiler.py:298` (2 + 1).

### Rule

Flag a class iff the dominant `self.<attr>` delegate receives at least 3 forwarders:

```
dominant !== null && dominant.count >= APOSD_THRESHOLDS.classDelegateForwarders   // 3
```

The two old clauses (`forwarders.length >= classForwarders`, and `count >= 2 && count >= methods * delegateShare`)
are both removed. No share condition: AsyncSession is a real proxy at 9 of 67 (13%), so a share
floor would cost recall.

### Edits

- `src/metrics/aposd-types.ts` `APOSD_THRESHOLDS`: remove `classForwarders` and `delegateShare`,
  add `classDelegateForwarders: 3`.
- `src/metrics/aposd-forwarding.ts`:
  - `classLevelFindings`: replace the `sharedDelegate` block and the `if` with the rule above.
  - `classFinding`: `dominant` is now non-null. Facts: keep `forwarders`, `publicMethods`,
    `dominantDelegate`, `dominantDelegateCount`; add `delegateForwarders` (names of the forwarders
    whose `forward.delegate === dominant.delegate` and `delegateKind === "self-attribute"`);
    replace `minForwarders` + `delegateShare` with `minDelegateForwarders: APOSD_THRESHOLDS.classDelegateForwarders`.
    Summary: `` `${cls.name} forwards ${dominant.count} of ${methods} public methods unchanged to ${dominant.delegate}` ``.
  - `dominantDelegate` is unchanged (already counts only `delegateKind === "self-attribute"`).
- `pass-through-method` findings are untouched (per-method findings still report the alias methods).

### Tests (`src/metrics/aposd.test.ts`, describe "aposd pass-through methods")

- Existing "flags a method that only forwards..." still passes (4 to `self._inner`).
- New "does not flag a class whose forwarders call its own methods": class with 4 methods
  `def visit_a(self, t): return self.visit_A(t)` -> `pass-through-class` is `[]`, while
  `pass-through-method` still has 4.
- New "does not flag two forwarders to one delegate or three spread over delegates": 2 of 4 to
  `self._a`; and 2 to `self._a` + 1 to `self._b` -> `[]`.
- New "flags three forwarders to one delegate regardless of class size": 3 to `self._q` among 10
  public methods -> one finding with `dominantDelegateCount: 3`, `delegateForwarders` of length 3.

### Expected tune effect

- TP kept: the 5 ids in the table above.
- FP removed (14): `sqlalchemy:lib/sqlalchemy/orm/session.py:1472`, `.../sql/compiler.py:7703`,
  `.../sql/sqltypes.py:2694`, `.../dialects/oracle/base.py:1127`, `.../engine/default.py:260`,
  `.../dialects/mssql/base.py:1677`, `.../sql/schema.py:331`, `.../ext/instrumentation.py:223`,
  `.../ext/hybrid.py:1389`, `.../dialects/postgresql/base.py:2137`, `.../dialects/postgresql/base.py:3079`,
  `pydantic:pydantic/type_adapter.py:69`, `pydantic:pydantic/json_schema.py:223`,
  `jinja:src/jinja2/compiler.py:298`.
- FP remaining (1): `sqlalchemy:lib/sqlalchemy/sql/type_api.py:1587` (TypeDecorator, 4 of 19 to
  `self.impl_instance`). Structurally identical to the TPs; not separable without semantics. Leave.
- FN unchanged (1): `sqlalchemy:lib/sqlalchemy/dialects/postgresql/base.py:3575` forwards to a
  parameter (`dialect.set_deferrable(dbapi_conn, value)`), dropping/reordering arguments, so no
  method is a forwarder at all. Candidate for a later iteration (parameter-delegate forwarding).

---

## 2. `aposd.repeated-handler`: skip already-aggregated handlers, require the same caught type

### What separates TP from FP (tune)

Flagged-yes (4): the handler re-raises a translated exception inline, same caught type every time.

| candidateId (prefix) | functions | caught | body |
| --- | --- | --- | --- |
| `sqlalchemy:lib/sqlalchemy/orm/session.py:3279` | 6 | `exc.NO_STATE` | `raise exc.UnmappedInstanceError(instance) from err` |
| `pydantic:pydantic/_internal/_validators.py:269` | 9 | `TypeError` | `raise TypeError(...)` |
| `pydantic:pydantic/_internal/_generate_schema.py:857` | 9 | `NameError` | `raise PydanticUndefinedAnnotation.from_name_error(e) from e` |
| `jinja:src/jinja2/nodes.py:511` | 8 | `Exception` | `raise Impossible() from e` |

Flagged-no (8):

- 7 are handlers whose whole body is ONE call to a helper: the handling is already aggregated in
  one place and the residue is a single line. `dialects/postgresql/asyncpg.py:617` and
  `dialects/sqlite/aiosqlite.py:194` (`self._handle_exception(error)`), `connectors/asyncio.py:186`
  (`self._adapt_connection._handle_exception(error)`), `engine/base.py:601`
  (`self._handle_dbapi_exception(e, None, None, None, None)`), `engine/cursor.py:1288`
  (`self.handle_exception(result, dbapi_cursor, e)`), `orm/sync.py:108` (`_raise_col_to_prop(...)`),
  `jinja2/environment.py:614` (`self.handle_exception(source=source)`).
- 1 is the same text behind different `except` clauses, i.e. not the same handling:
  `jinja:src/jinja2/loaders.py:393` (`OSError`, `(ValueError, KeyError)`, `TemplateNotFound`).

### Rule

1. New handler fact `delegates: boolean`: the handler body has exactly one statement and that
   statement is a bare call (`call(...)`, `await call(...)`, `return call(...)`,
   `return await call(...)`). A `raise X(...)` is NOT delegating.
2. `repeatedHandlerFindings` skips handlers with `delegates === true` (in addition to the existing
   `callable === null || (calls === 0 && statements < 2)` skip).
3. Group by caught type AND body: key `` `${handler.exceptionType ?? ""}\0${handler.bodyKey}` ``
   instead of `bodyKey` alone.
4. Threshold unchanged: `repeatedHandlerFunctions: 3` distinct functions. (Lowering to 2 would gain
   the one FN but flag at least 5 labelled-no groups: `flask ctx.py:56`, `orm/session.py:4678`,
   `sql/coercions.py:776`, `pydantic/v1/validators.py:248`, `packaging/pylock.py:163`.)

### Edits

- `src/python/aposd-fact-types.ts` `HandlerFact`: add
  `/** The body is a single call: handling already lives in one helper. */ delegates: boolean;`
- `src/python/aposd-uses.ts` `handlerAt`: compute once
  `const statements = statementsOf(body);` and set `statements: statements.length`,
  `delegates: statements.length === 1 && singleCall(statements[0]) !== null`.
  Import `singleCall` from `./aposd-forward.ts` (the file already imports `calleeOf` from there;
  `singleCall` already handles expression statements, `return` and `await`).
- `src/metrics/aposd-exceptions.ts` `repeatedHandlerFindings`: apply rules 2 and 3. The group
  value also keeps `exceptionType`. `ownerKey` stays `` `handler:${digest(key)}` `` with the new
  key. Facts: add `exceptionType: first.exceptionType` (string or null); the rest unchanged.
  Summary: `` `the same except ${type ?? ""} body appears in ${n} functions; aggregate the handling in one place` `` (trim the double space when type is null).
- `src/research/gold-candidates.ts`: section 0 above. Do not add the new filters to its grouping.

### Tests

- `src/python/aposd-facts.test.ts` "normalizes handlers...": additionally expect
  `handlers[0].delegates === true` (`log(err)`), `handlers[2].delegates === false` (`pass`). Add a
  case with `except E as e:\n raise X() from e` -> `delegates: false`, and a two-statement body
  (`log(e)` then `return None`) -> `false`, and `return handle(e)` -> `true`.
- `src/metrics/aposd.test.ts` describe "aposd exception density":
  - Existing "flags dense try blocks and the same handler repeated across functions" still passes
    (body is two statements, same `OSError`); additionally expect `facts.exceptionType === "OSError"`.
  - New "does not flag handlers that already delegate to one helper": three functions with
    `except OSError as e:\n        self_handle(e)` (use `guarded(n, "handle(e)")`) -> `[]`.
  - New "does not group the same body behind different exception types": three functions with
    body `raise Missing(x) from e` but `except OSError`, `except KeyError`, `except ValueError` -> `[]`
    (extend `guarded` with an optional exception-type argument).
  - New "flags the same inline re-raise for the same type in three functions":
    `guarded(n, "raise Missing(x) from e")` x3 -> one finding, `functions: 3`.

### Expected tune effect

- TP kept (4): the ids in the first table (every member has the same caught type, none delegates).
- FP removed (8): the 7 delegating ids listed above (rule 2) and `jinja:src/jinja2/loaders.py:393`
  (rule 3: three singleton groups).
- FN unchanged (1): `pydantic:pydantic/fields.py:530` (2 functions).
- Unflagged-no items stay unflagged (all have 2 functions).

---

## 3. `aposd.shallow-module`: absolute, standalone, behaviour-carrying classes only

### Why every current flag is wrong (tune: 17 flagged-no, 0 yes)

The rule is rank-relative (lowest decile of `body / interfaceCost`), so every audited set gets
10% of its units flagged no matter how they look. The 17 labelled flags fall into three groups:

- No real method surface: fewer than 3 public behaviour methods (only dunders, properties, or one
  or two methods). Descriptors, value holders, exception classes, dataclasses. 11 items:
  `flask:src/flask/config.py:20` (`__init__/__get__/__set__`), `rich:rich/styled.py:11`,
  `sqlalchemy:lib/sqlalchemy/testing/pickleable.py:68`, `pydantic:pydantic/v1/utils.py:629`,
  `pydantic:pydantic/_internal/_config.py:62` (50 attributes, 2 methods),
  `pydantic:pydantic/v1/validators.py:638`, `attrs:src/attr/_make.py:2902`,
  `attrs:src/attr/_make.py:3084`, `packaging:src/packaging/dependency_groups.py:36`,
  `packaging:src/packaging/pylock.py:386`, `packaging:src/packaging/_tokenizer.py:21`.
- The interface is mandated by a base class, not chosen by this class (protocol or framework
  dispatch). 4 items: `sqlalchemy:lib/sqlalchemy/util/_immutabledict_cy.py:72` (`Dict[...]`),
  `dateutil:src/dateutil/tz/tz.py:133` (`datetime.tzinfo`), `jinja:src/jinja2/compiler.py:250` and
  `jinja:src/jinja2/idtracking.py:230` (`NodeVisitor` subclasses with `visit_*` methods).
- The class is an extension point that other classes subclass; its small methods are overridable
  hooks. 2 items: `flask:src/flask/sessions.py:100` (SessionInterface), `jinja:src/jinja2/visitor.py:16`
  (NodeVisitor).

### Rule

Only class units can be findings. A class unit is flagged iff ALL hold:

1. Existing gates, unchanged: `interfaceCost >= depthMinInterface (8)`, `callables > 0`, `body > 0`,
   `!interfaceBase` (ABC/Protocol/Enum/NamedTuple/TypedDict or inherits a workspace interface),
   `stubShare < 0.5`, class is public and not nested in a function.
2. Behaviour surface: at least `depthMinMethods = 3` public methods that are not dunders, not
   stubs, and not property-like. Property-like = any decorator `d` with `d === "property"`,
   `d.endsWith("property")` (covers `cached_property`, `util.memoized_property`),
   `d.endsWith(".setter")`, `d.endsWith(".deleter")`.
3. Standalone: every entry of `cls.bases` matches
   `/^(?:object|(?:[A-Za-z_][A-Za-z0-9_]*\.)*Generic(?:\[.*\])?)$/s`. Any other base (workspace or
   external, including keyword entries such as `metaclass=...`) disqualifies.
4. Not an extension point: no class in the workspace names it as a base
   (`ClassIndex.hasSubclass(cls.name)` is false; name-based, so a same-named class elsewhere
   conservatively disqualifies).
5. Absolute depth: `ratio = body / interfaceCost <= depthMaxRatio = 1.25`. No decile, no minimum
   population: one shallow class in a one-file workspace is flagged, and a healthy codebase gets
   zero findings.

Module units are still built by `depthUnits` (the `aposd.depth.units.*` metric is unchanged) but are
never selected. Reason: on the tuning checkouts the absolute rule applied to modules picks
function-per-entry registries (`sqlalchemy sql/operators.py`, `jinja2/tests.py`,
`sqlalchemy util/cython.py`), which are libraries of functions, not shallow abstractions; the gold
set does not label module units either. Revisit modules only with labelled evidence.

### What it is expected to flag

Nothing among the labelled tune items. Across the 8 tuning checkouts (2 to 250 eligible units each)
it flags exactly three classes, all unlabelled:

- `sqlalchemy/ext/instrumentation.py:223` InstrumentationManager: 13 public methods, each one or two
  lines (`setattr`, `delattr`, `pass`), interface cost 53 over 36 lines, ratio 0.68. Textbook shallow.
- `sqlalchemy/log.py:99` InstanceLogger: `debug/info/warning/error/critical` one-line wrappers over
  `log`, ratio 1.22.
- `pydantic/v1/mypy.py:718` PydanticModelField: 6 constructor fields, `serialize` returns
  `self.__dict__`, `deserialize` is `cls(**data)`, ratio 1.16.

That is the intended shape: a standalone class whose every public method costs the caller about as
much to learn as it hides. Tune precision becomes undefined (0 flags on labelled items) rather
than 0; the held-out FN, if it is a subclass or has fewer than 3 behaviour methods, will stay
missed. That trade is accepted for this iteration.

### Edits

- `src/metrics/aposd-types.ts` `APOSD_THRESHOLDS`: remove `depthMinPopulation` and `depthDecile`;
  add `depthMaxRatio: 1.25`, `depthMinMethods: 3`. Keep `depthMinInterface: 8`.
- `src/metrics/aposd-bases.ts` `ClassIndex`: add a private `subclassed = new Set<string>()` filled in
  the constructor with `baseName(base)` for every base of every class, and
  `hasSubclass(name: string): boolean`.
- `src/metrics/aposd-depth.ts`:
  - `DepthUnit`: add `behaviorMethods: number`, `standalone: boolean`, `subclassed: boolean`.
  - `depthUnits` (class branch): compute
    `behaviorMethods = members.filter(fn => fn.isPublic && !isDunder(fn.name) && !fn.stub && !propertyLike(fn)).length`
    (`isDunder` is exported from `../python/aposd-forward.ts`), `standalone` from rule 3,
    `subclassed = index.hasSubclass(cls.name)`. Module units: `behaviorMethods: 0`,
    `standalone: false`, `subclassed: false`. Pass them through `unit(...)` (prefer an options
    object over three more positional parameters; `unit` already has 9).
  - `eligible`: add `unit.kind === "class" && unit.behaviorMethods >= depthMinMethods &&
    unit.standalone && !unit.subclassed && unit.ratio <= depthMaxRatio`.
  - `shallowUnits`: `units.filter(eligible).sort(byRatio)`; drop the population and slice lines;
    update the doc comment (no decile).
  - `shallowFindings` facts: remove `decileCutoff`; add `behaviorMethods`, `minMethods`
    (`depthMinMethods`), `maxRatio` (`depthMaxRatio`). `unitKind` stays (always `"class"` now).
    Keep `advisoryOnly`. Summary unchanged.
- Leave the `policy.failOnNew` rejection of `aposd.shallow-module` as is (still advisory).
- Docs: `docs/aposd-review.md` table rows for the three kinds; `SPEC.md` sentence near line 809
  ("selected by rank within the audited set") -> absolute ratio on standalone classes;
  `CHANGELOG.md` `[Unreleased]`.

### Tests

Rewrite (they encode the decile):

- `src/metrics/aposd.test.ts` describe "aposd shallow modules": replace both tests.
  - "flags a standalone class of one-line public methods": one file,
    `class Thin:` with 4 methods `def mN(self, a, b):\n        return a` -> one finding;
    facts match `{ unitKind: "class", publicCallables: 4, requiredParams: 8, behaviorMethods: 4 }`,
    `ratio <= 1.25` (cost 12, body 8).
  - "does not flag a deep class": same 4 signatures, 10 body lines each -> `[]`.
  - "does not flag subclasses, subclassed classes, dunder-only classes or modules": (a) `class Thin(Base)`;
    (b) `Thin` plus `class Child(Thin): pass` in another file; (c) a class with `__init__` taking 8
    params, `__eq__`, `__repr__` and two `@property` getters; (d) a module of 6 two-line public
    functions with 2 params each -> each `[]`.
  - "treats object and Generic bases as standalone": `class Thin(object)` and
    `class Thin(Generic[T])` are flagged.
- `src/metrics/aposd-review.test.ts`:
  - "never flags data-only classes or more units than the decile rank": keep the data-only half;
    replace the tied half by asserting 20 single-method `T{i}` classes give `[]` (fewer than 3
    behaviour methods). Rename to "never flags data-only or single-method classes".
  - "excludes abstract interfaces from shallow-module ranking" and "excludes Enum classes and
    subclasses of workspace interfaces from shallow ranking" should still pass unchanged (both expect `[]`).
  - "rejects the rank-relative shallow-module kind in failOnNew": behaviour unchanged; rename to
    "rejects the advisory shallow-module kind in failOnNew".

### Expected tune effect

All 17 flagged-no ids listed above become unflagged (11 by rule 2, 4 by rule 3, 2 by rule 4).
No labelled item becomes flagged. tp 0, fp 0, fn 0, tn 30.

---

## Order of work and verification

1. Section 0 only, then re-score and confirm identical numbers to `iter0-baseline.json`.
2. Sections 1, 2, 3 (independent; one commit each is fine).
3. `bun test src/metrics/aposd.test.ts src/metrics/aposd-review.test.ts src/python/aposd-facts.test.ts src/research`
   then `bun run check:all`. Removing threshold keys is a compile-time check on every reader
   (`grep -rn "classForwarders\|delegateShare\|depthDecile\|depthMinPopulation\|decileCutoff" src docs` must be empty).
4. Re-score as `iter1` and compare with the table at the top. The threshold object is part of the
   analysis identity (`detail.thresholds`), so `aposd.*` deltas against older reports are withheld
   by design; no golden snapshot contains these keys.

Do not open held-out items or checkouts (click, numpy, requests, sniffio) while implementing.

## Notes for iteration 2 (not part of this change)

- `aposd.exception-density` (9 FP, 0 TP): flagged files are small modules (32 to 80 executable
  lines with 3 or 4 tries: import fallbacks, platform probes) or one-statement translate/re-raise
  handlers (`pydantic/_internal/_validators.py:69`: 22 tries, 20 of them a single `raise`).
  Directions: a minimum module size, ignoring module-level (callable `null`) and import-guard
  tries, and measuring tries per function rather than per file. Keep the finding's range starting
  at the file's first `try` or the candidate ids stop matching.
- `aposd.pass-through-class` residual FN: forwarding to a parameter delegate with dropped or
  reordered arguments (`postgresql/base.py:3575`).
- `aposd.repeated-handler` residual FN: two-function groups; needs a second signal (for example
  handler uses the bound exception's attributes) before the threshold can drop to 2.
