# APOSD detector iteration 2 of 5: design

Scope: three kinds.

1. `aposd.exception-density` (tune 0 TP / 9 FP): replace the try-rate rule with a count of broad handlers that swallow silently.
2. `aposd.pass-through-variable` (tune 9 TP / 4 FP): measure the shortest chain to a read, not the longest.
3. `aposd.repeated-handler` (tune 4 TP / 1 FP / 1 FN): treat a single call on something `self` owns as delegation.

`aposd.shallow-module` is deliberately NOT changed; section 4 gives the evidence against the proposed base-rule relaxation.
`aposd.pass-through-class` is not changed (residual FP `sqlalchemy:lib/sqlalchemy/sql/type_api.py:1587` is structurally identical to the TPs).

Everything stays deterministic and offline: one new boolean handler fact, no new parsing.

Evidence base: only `docs/research/aposd-evaluation/runs/iter1-tighten-class-handler-shallow.json` (`kinds`, `tuneItems` excerpts) and the detector source. No checkout, no `data/` file and no held-out item was read. Where an excerpt hides lines the claim is marked "inferred" and must be confirmed by the re-score.

Expected tune result:

| Kind | Now TP / FP / FN | Expected TP / FP / FN | Precision | Recall |
| --- | --- | --- | --- | --- |
| exception-density | 0 / 9 / 0 | 0 / 0 / 0 | 0 -> n/a (no flags on labelled items) | n/a |
| pass-through-variable | 9 / 4 / 0 | 9 / 0 / 0 (9 / 2 / 0 if both inferred cases fail) | 0.69 -> 1.00 (floor 0.82) | 1.00 -> 1.00 |
| repeated-handler | 4 / 1 / 1 | 4 / 0 / 1 | 0.80 -> 1.00 | 0.80 -> 0.80 |

---

## 1. `aposd.exception-density`: count broad handlers that swallow silently

### What the labels say (tune: 22 items, all `no`, 9 flagged)

A raw try-rate flags modules whose job is exception handling. Every labelled item is one of:

- Translation at a boundary (each handler is a `raise Other(...)`): `pydantic:pydantic/_internal/_validators.py:69`, `packaging:src/packaging/_elffile.py:48`, `packaging:src/packaging/pylock.py:161`, `jinja:src/jinja2/nodes.py:164`, `flask:src/flask/ctx.py:54`, `sqlalchemy:lib/sqlalchemy/sql/sqltypes.py:1842`, `pydantic:pydantic/deprecated/config.py:21`, `rich:rich/_unicode_data/__init__.py:44`.
- Narrow, expected-condition handling (`StopIteration`, `ImportError`, `OSError`, `AttributeError`, `TypeError` with `return`/`pass`/a default): `rich:rich/_loop.py:9`, `pydantic:pydantic/v1/version.py:5`, `pydantic:pydantic/_internal/_docs_extraction.py:58`, `sqlalchemy:lib/sqlalchemy/testing/entities.py:28`, `dateutil:src/dateutil/relativedelta.py:496`, `rich:rich/_windows.py:15`.
- IO boundary with broad handlers that clean up and re-raise: `jinja:src/jinja2/bccache.py:76` (`except BaseException: remove_silent(); raise`, `except Exception: if not self.ignore_memcache_errors: raise`), `sqlalchemy:lib/sqlalchemy/testing/util.py:82`.

Two independent facts follow, each supported by labelled negatives:

- Silent but narrow is fine (`_loop.py:9`: three `except StopIteration: return`; `_docs_extraction.py:58`: `except OSError: pass`, `except SyntaxError: pass`).
- Broad but re-raising or acting is fine (`pylock.py:161`: seven `except Exception as e: raise ...`; `nodes.py:164`: eight; `bccache.py:76`).

What "define errors out of existence" warns about, and no labelled item shows, is the remaining quadrant: a module that repeatedly catches everything and does nothing with it. Those errors are hidden, not designed away.

### Rule

A handler is a silent broad handler iff ALL hold:

1. Broad: `exceptionType === null` (bare `except:`), or any member of the caught type has last dotted segment `Exception` or `BaseException`. Members: reuse `typeKey(exceptionType).split(",")`, then `part.split(".").at(-1)`.
2. No raise: `handler.reraises === false` (new fact: the handler body contains no `raise` statement in its own scope).
3. No call: `handler.calls === 0`.
4. Bound exception unused: `!handler.bodyKey.split(" ").includes("$e")` (`bodyKey` already masks the bound name as `$e`).

Flag the module iff it has at least `silentBroadHandlers = 3` such handlers. The try-rate (`tryMinCount`, `triesPer100Sloc`) is no longer a condition; the rate stays in the facts as context only. Module-level handlers (`callable === null`) count like any other.

No condition names a path, a library or an exception class other than the two builtin catch-alls.

### What it is expected to flag

- Modules such as a plugin loader, a pretty-printer or a cleanup routine with three or more `except Exception: pass` / `except: continue` / `except Exception: return None` / `except BaseException: value = default`.
- Nothing among the 22 labelled tune items. In their excerpts the only broad handlers are in `pylock.py:161`, `nodes.py:164` (all raise), `bccache.py:76` (raise or call) and `testing/util.py:82` (bare `except:` that calls `sys.exc_info()`); every other item has only narrow types.
- Unlabelled flags on the tuning repos are unknown (no checkout read). Report their count and paths after the re-score; if there are more than about ten, list them in the run notes for the next iteration rather than adding conditions now.

This cannot be scored for recall: the gold set has no positive. The claim is only that the 9 FPs go and that what remains is the unambiguous case.

### Edits

- `src/python/aposd-fact-types.ts` `HandlerFact`: add
  `/** The body contains a raise statement in its own scope. */ reraises: boolean;`
- `src/python/aposd-uses.ts` `handlerAt`: compute with the already imported `walkOwn`:
  `let reraises = false; walkOwn(body, (node) => { if (node.name === "RaiseStatement") reraises = true; });`
  and set `reraises` in the returned fact.
- `src/metrics/aposd-types.ts` `APOSD_THRESHOLDS`: remove `tryMinCount` and `triesPer100Sloc`; add `silentBroadHandlers: 3`.
- `src/metrics/aposd-exceptions.ts`:
  - Move `typeKey` above `densityFinding`. Add
    `const CATCH_ALL = new Set(["Exception", "BaseException"]);`
    `function isBroad(type: string | null): boolean` (rule 1) and
    `function isSilentBroad(handler: HandlerFact): boolean` (rules 1 to 4).
  - `densityFinding`: `const silent = tries.flatMap((t) => t.handlers).filter(isSilentBroad);`
    return null when `silent.length < APOSD_THRESHOLDS.silentBroadHandlers` (keep the `first === undefined || sloc === 0` guard).
  - Range: unchanged (start of the file's first `try`, end of the furthest try). The gold candidate id is the first try line; do not move it.
  - Summary: `` `${silent.length} broad except handlers swallow errors silently (no raise, no call) among ${tries.length} try blocks; handle them, narrow the type or define the error out of existence` ``.
  - Facts: keep `ownerKey: "module"`, identity fields, `tryBlocks`, `executableSloc`, `triesPer100Sloc`. Remove `minTries`, `minTriesPer100Sloc`. Add `silentBroadHandlers: silent.length`, `minSilentBroadHandlers: APOSD_THRESHOLDS.silentBroadHandlers`, `members: silent.map((h) => ({ startLine: h.range.start.line, endLine: h.range.end.line }))`.
- `src/research/gold-candidates.ts`: no change (it reads the flag from the finding at the first try line).
- `src/metrics/aposd.ts`: no change; `aposd.exception-dense-modules` still counts the findings.

### Tests

- `src/python/aposd-facts.test.ts`: new "records whether a handler raises in its own scope": body `raise X() from e` -> `reraises: true`; `if c:\n            raise` -> `true`; `pass` -> `false`; `return None` -> `false`; a body that only defines `def later():\n            raise X()` -> `false`.
- `src/metrics/aposd.test.ts` describe "aposd exception density":
  - Existing "flags dense try blocks and the same handler repeated across functions": its handlers are `except OSError as e: log(e); return None`, which is no longer dense. Drop the `exception-density` expectation there (keep the `repeated-handler` one), rename to "flags the same handler repeated across functions", and assert `kind(all, "aposd.exception-density")` is `[]`.
  - New "flags a module with three silent catch-all handlers": `guarded(n, "pass", "Exception")` for a, b, plus one function with a bare `except:` and body `return None` -> one finding; facts match `{ silentBroadHandlers: 3, minSilentBroadHandlers: 3, tryBlocks: 3 }` and `members` has length 3; `range.start.line` is the first `try` line.
  - New "does not flag narrow, re-raising, acting or two silent handlers": each of these gives `[]`: three `guarded(n, "pass", "KeyError")`; three `guarded(n, "raise Missing(x) from e", "Exception")`; three `guarded(n, "cleanup()\n        raise", "BaseException")`; three `guarded(n, "log(e)", "Exception")`; three `guarded(n, "last = e", "Exception")`; two `guarded(n, "pass", "Exception")` plus one `guarded("c", "pass", "KeyError")`.
  - New "treats a tuple containing Exception as broad": three `guarded(n, "continue_ = False", "(KeyError, Exception)")` -> one finding.
- `grep -rn "tryMinCount\|triesPer100Sloc\|minTries" src docs` must return only the `triesPer100Sloc` fact line in `aposd-exceptions.ts`.

### Expected tune effect

- FP removed (9): `pydantic:pydantic/deprecated/config.py:21`, `packaging:src/packaging/_elffile.py:48`, `pydantic:pydantic/_internal/_docs_extraction.py:58`, `pydantic:pydantic/_internal/_validators.py:69`, `rich:rich/_unicode_data/__init__.py:44`, `jinja:src/jinja2/bccache.py:76`, `sqlalchemy:lib/sqlalchemy/testing/entities.py:28`, `pydantic:pydantic/v1/version.py:5`, `rich:rich/_loop.py:9`.
- No labelled item becomes flagged. tp 0, fp 0, fn 0, tn 22.

---

## 2. `aposd.pass-through-variable`: shortest chain to a read

### What separates TP from FP (tune)

`explore` reports the LONGEST chain of pure hops. A root that hands the parameter straight to a function that reads it, and also to a helper that forwards it, is flagged on the strength of the long path. All four FPs have that shape:

| candidateId | direct read one call below the root | long path that got it flagged |
| --- | --- | --- |
| `packaging:src/packaging/pylock.py:395:...:d` | `_get(d, str, "name")` in `_from_dict` (excerpt line 397); `_get` does `d.get(key)` | `_get_required_as` -> `_get_as` -> `_get` |
| `packaging:src/packaging/direct_url.py:164:...:d` | `_get(d, str, "requested_revision")` (line 168) | `_get_required` -> `_get` |
| `dateutil:src/dateutil/tz/tz.py:779:...:dt` | inferred: `is_ambiguous` calls `_datetime_to_timestamp(dt)` itself in its hidden 14 lines | `_find_last_transition` -> `_datetime_to_timestamp` |
| `pydantic:pydantic/mypy.py:994:...:fields` | inferred: `add_model_construct_method` calls `self.get_field_arguments(fields, ...)`, which iterates `fields` | `should_init_forbid_extra` -> `is_dynamic_alias_present` |

In these the root is where the value is used; it is the subject of a helper family, not something threaded through layers that ignore it.

All nine TPs are single-path: the root passes the parameter at one site (or to two functions that both only forward it), and every path needs 2 or more intermediates before anything reads it:
`rich:rich/console.py:2156:...:emoji` (input -> print -> _collect_renderables -> render_str), `pydantic:pydantic/v1/schema.py:109:...:ref_prefix` and `:162:...:ref_prefix`, `jinja:src/jinja2/filters.py:1612:...:context`, `sqlalchemy:lib/sqlalchemy/testing/assertions.py:440:...:msg`, `jinja:src/jinja2/environment.py:1072:...:globals` (both `get_template` and `select_template` only forward to `_load_template`), `sqlalchemy:lib/sqlalchemy/dialects/sqlite/base.py:2442:...:schema`, `flask:src/flask/sansio/scaffold.py:296:...:rule` and `:312:...:rule`.

### Rule

The chain reported for a root is the SHORTEST chain of pure hops that ends at a read. Flag iff that shortest chain has at least `passThroughIntermediates = 2` intermediates. Everything else is unchanged: any unresolved pass below a hop still makes the chain unconfirmed, roots are still pure parameters not reached from another pure parameter, the threshold stays 2.

Shortest is never longer than longest, so this can only remove flags.

### Edits

- `src/metrics/aposd-variables.ts`:
  - `absorb`: change the comparison `sub.used.length + 1 > best.used.length` to `sub.used.length + 1 < best.used.length`.
  - `Best.used` doc comment: "Shortest chain of pure hops ending where the value is actually read."
  - `explore` doc comment: "Best chain" -> "Shortest chain to a read".
  - `variableFinding` facts: add `chainSelection: "shortest"`. `intermediates`, `chain`, `resolution`, `minIntermediates` unchanged. Summary unchanged.
  - File header comment: add "measured along the shortest resolved chain to a read".
- No fact-base change, no threshold change. `src/research/gold-candidates.ts` unchanged (it reads `facts.chain`).

### Tests (`src/metrics/aposd.test.ts`, describe "aposd pass-through variables")

- Existing three tests pass unchanged (single-path chain).
- New "does not confirm a parameter the root also hands straight to a reader": the `chain` source with `top` changed to
  `def top(ctx, x):\n    probe(ctx)\n    return mid(ctx, x)` and an added `def probe(ctx):\n    return ctx.ready` -> no finding for `ctx`.
- New "reports the shortest chain to a read": `top(ctx)` calls `a(ctx)`; `a` calls `b(ctx)` and `far(ctx)`; `b` reads `ctx.v`; `far` calls `farther(ctx)`; `farther` reads `ctx.w` -> one finding with chain `["top", "a", "b"]`, `intermediates: 2`, `chainSelection: "shortest"`.
- New "still confirms when every branch only forwards": `top(ctx, k)` does `return left(ctx) if k else right(ctx)`; `left` and `right` each `return low(ctx)`; `low` reads `ctx.v` -> one finding, `intermediates: 2`.

### Expected tune effect

- TP kept (9): the ids listed above.
- FP removed: `packaging:src/packaging/pylock.py:395:aposd.pass-through-variable:d` and `packaging:src/packaging/direct_url.py:164:aposd.pass-through-variable:d` (visible in the excerpts); `dateutil:src/dateutil/tz/tz.py:779:aposd.pass-through-variable:dt` and `pydantic:pydantic/mypy.py:994:aposd.pass-through-variable:fields` (inferred from hidden lines).
- If either inferred item stays flagged, leave it. Do not add a positional or naming condition to remove it: "first parameter in every hop" would also drop the TP `jinja:src/jinja2/filters.py:1612:...:context`.
- Unflagged-no items stay unflagged.

---

## 3. `aposd.repeated-handler`: a single call on something `self` owns is delegation

### Evidence

Remaining FP `sqlalchemy:lib/sqlalchemy/connectors/asyncio.py:186`: three handlers whose whole body is `self._adapt_connection._handle_exception(error)`. Iteration 1 skips handlers that delegate to one helper, but `delegatesToHelper` only accepts a plain name or `self.method(...)`; a helper on a collaborator held by `self` is the same situation (handling already lives in one place) and is labelled `no` exactly like the `self._handle_exception(error)` groups (`dialects/postgresql/asyncpg.py:617`, `dialects/sqlite/aiosqlite.py:194`).

The existing exclusion of logging (`logger.warning(...)`, `self._log.error(e)`) is kept: logging is not aggregated handling.

### Rule

`delegates` is true iff the handler body is one statement, that statement is a single call (`singleCall`), and the callee is one of:

- a plain name, not uppercase-initial (unchanged);
- `self.<method>` (unchanged);
- new: a member chain rooted at `self` of any depth (`self.a.b(...)`, `self.a.b.c(...)`) whose final property name is not uppercase-initial and is not a logging method: `debug`, `info`, `warning`, `warn`, `error`, `exception`, `critical`, `fatal`, `log`.

Threshold stays 3 functions.

### Edits

- `src/python/aposd-uses.ts`:
  - Add `const LOG_METHODS = new Set(["debug", "info", "warning", "warn", "error", "exception", "critical", "fatal", "log"]);`
  - Add `selfRootedMethod(target: Node | undefined, text: string): string | null`: when `target` is a `MemberExpression` with three children ending in a `PropertyName`, walk `children[0]` down through nested `MemberExpression`s; return the outer property name iff the innermost object is a `VariableName` equal to `self` and the chain has at least two attribute steps; else null.
  - `delegatesToHelper`: after `calleeOf` returns `other`, try `selfRootedMethod(call.children[0], text)`; delegate iff the name is non-null, not uppercase-initial and not in `LOG_METHODS`. Update the doc comment.
- `src/metrics/aposd-exceptions.ts`: no change.

### Tests

- `src/python/aposd-facts.test.ts`:
  - "marks only single-call handler bodies as delegating": add `self._conn._handle_exception(e)` -> `true`, `return self.environment.handle_exception()` -> `true`.
  - "does not treat logging calls or constructors as delegation": unchanged (`return self._log.error(e)` stays `false`, `logger.warning('x', e)` stays `false`); add `self.pool.Result(e)` -> `false` and `other.owner.handle(e)` -> `false`.
- `src/metrics/aposd.test.ts`: new "does not flag handlers that delegate to a collaborator's helper": three `guarded(n, "self.conn.handle(e)")` -> `repeated-handler` is `[]`.

### Expected tune effect

- FP removed (1): `sqlalchemy:lib/sqlalchemy/connectors/asyncio.py:186`.
- TP kept (4): `sqlalchemy:lib/sqlalchemy/orm/session.py:3279`, `jinja:src/jinja2/nodes.py:511`, `pydantic:pydantic/_internal/_validators.py:269`, `pydantic:pydantic/_internal/_generate_schema.py:857` (all bodies are `raise`).
- FN unchanged (1): `pydantic:pydantic/fields.py:530` (2 functions). Lowering the threshold to 2 for translating handlers would add three labelled-no groups for this one yes (`packaging:src/packaging/pylock.py:163`, `flask:src/flask/ctx.py:56`, `pydantic:pydantic/v1/validators.py:248`). The only separator (the handler reads `e.qualifier`) rests on one example, so it is not adopted.

---

## 4. `aposd.shallow-module`: no change, with reasons

The suggested relaxation (only workspace-resolved or interface bases disqualify) is contradicted by the tune labels. Two of the four items that iteration 1's rule 3 removed have EXTERNAL bases and one-line behaviour methods, and both are labelled `no`:

- `sqlalchemy:lib/sqlalchemy/util/_immutabledict_cy.py:72` `ImmutableDictBase(Dict[_KT, _VT])`: `clear`, `pop`, `popitem`, `setdefault`, `update` each one line.
- `dateutil:src/dateutil/tz/tz.py:133` `tzoffset(datetime.tzinfo)`: `utcoffset`, `dst`, `tzname`, `fromutc`, `is_ambiguous` each one or two lines.

Both pass the other gates (3 or more behaviour methods, not subclassed), so they would very likely come back as FPs. An external base is exactly the case where the interface is mandated by a protocol the class does not own. The ratio cut is not touched either. The held-out FP and FN stay as they are; a later iteration needs a separator that is not "has an external base" (for example whether the method names override nothing, which needs knowledge of the external base and is not available offline).

---

## Docs

- `docs/aposd-review.md` table:
  - `aposd.exception-density`: Signal "Broad `except` handlers (bare, `Exception`, `BaseException`, alone or in a tuple) in one module that swallow silently: no `raise`, no call, bound exception unused. Narrow handlers, translation (`raise Other(...) from e`), cleanup-and-re-raise and handlers that call anything never count." Threshold "3 or more such handlers".
  - `aposd.repeated-handler`: extend the ignored list with "or to a helper on an object `self` holds (`self.x.handle(...)`); logging calls are not helpers".
  - `aposd.pass-through-variable`: Signal "... through the shortest chain of resolved calls before something reads it. A function that also hands the parameter straight to something that reads it is not a pass-through."
- `SPEC.md` section near line 808: add one sentence: "`aposd.exception-density` counts broad handlers that swallow silently, not `try` blocks per line."
- `CHANGELOG.md` `[Unreleased]` / Changed: one entry naming the three changes and that thresholds changed (`tryMinCount`, `triesPer100Sloc` removed; `silentBroadHandlers` added), so `aposd.*` deltas against older reports are noncomparable.

## Order of work and verification

1. Section 2 (one-character logic change plus tests).
2. Section 3.
3. Section 1 (fact, threshold keys, detector, tests, docs).
4. `bun test src/metrics/aposd.test.ts src/metrics/aposd-review.test.ts src/python/aposd-facts.test.ts src/research`, then `bun run check:all`.
5. Re-score as `iter2` with the same procedure as iteration 1 and compare with the table at the top. Also record the unlabelled `aposd.exception-density` flags on the tuning repos (count and paths).

Do not open held-out items or checkouts while implementing.

## Notes for iteration 3 (not part of this change)

- `aposd.repeated-handler` held-out recall is 0 (0 TP, 3 FN in `kinds`). The tune set has only one FN, so the cause cannot be designed against here; check after this iteration whether the threshold of 3 or the same-type grouping is responsible, using tune-side near misses only.
- `aposd.pass-through-class` FN `sqlalchemy:lib/sqlalchemy/dialects/postgresql/base.py:3575` (forwarding to a parameter delegate with reordered arguments).
- `aposd.exception-density` has no labelled positive anywhere; any further tuning needs positives added to the gold set first.
