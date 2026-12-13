# aposd-devised: hand-written corpus for two APOSD rules

Small, self-contained Python files written to exercise two design rules from
*A Philosophy of Software Design*:

- `shallow-module/` (ids `sm-*`): a class whose interface costs about as
  much to learn as the functionality it provides.
- `exception-density/` (ids `ed-*`): error handling that multiplies
  special cases (many handlers, exceptions for ordinary states, handling
  repeated at every layer) where the errors could be defined out of
  existence, masked low down, or aggregated in one place.

Every file compiles on its own (`python -m py_compile`); imports of
fictional packages (`webkit`, `processor_sdk`, `mirror_sync`, `.errors`) are never
executed by the benchmark. Files are 20 to 120 lines. There are 33
`shallow-module` files (17 positive, 16 negative) and 28 `exception-density`
files (15 positive, 13 negative).

## labels.json

One entry per file:

| field | meaning |
| --- | --- |
| `id` | unique across both rules: `sm-p01`, `ed-n03` (`p` positive, `n` negative) |
| `kind` | the rule the label is for |
| `file` | path relative to this directory |
| `label` | `positive` (the rule should flag the unit) or `negative` |
| `difficulty` | `easy`, `medium` or `hard` (see below) |
| `unit` | what is scored (see "Scoring unit") |
| `cross` | expected result of the *other* rule on this file |
| `rationale` | why the label holds; counts in it were recounted from the code |

## Scoring unit

**shallow-module.** The unit is the single class named in `unit`. A
detector is correct on a positive when it flags that class, and correct on a
negative when it flags no class in the file. Other classes that share a file
with the unit are never expected findings. Most are of kinds the rule
excludes outright:

- exception classes (`InventoryError` in `sm-n05`);
- interface definitions: `Protocol` and ABC classes (`UserRepository` in
  `sm-p10`, `BlobStore` in `sm-n06`);
- data records (`LineItem` in `sm-n02`, `Order` in `sm-p12`).

Two files also hold a second *scoreable* class, which is deep and must not
be flagged: `LeaseTable` beside the shallow unit `ShardCoordinator` in
`sm-p17`, and the private engine `_FormulaEngine` behind the unit
`PriceFormula` in `sm-n15`.

A finding on any class other than `unit` counts as a false positive, in
positive files too (in `sm-p17` a detector must flag `ShardCoordinator` and
only it). Module-level functions are not scored by this rule, but private
module-level helpers count towards the depth of the class that uses them
(policy 3).

**exception-density.** The unit is the whole module (`unit` is `module`):
one verdict per file, based on every `try`/`except`, `raise`, exception
class and `contextlib.suppress` in it.

**`cross`.** `negative` means the file contains something the other rule
does score and that rule must not flag it: on `ed-*` files, a scoreable
class (not an exception, interface or record); on `sm-*` files, any `try`,
`except`, `raise` or `contextlib.suppress`. `n/a` means the file contains
nothing the other rule scores (for example an `ed-*` file with only
functions, exception classes or data records), so any finding from it is a
false positive. No file is a cross positive.

## Exemption policies (shallow-module)

1. **Data records are exempt.** A class whose job is to carry named values
   (a dataclass, settings record or value tuple, possibly with derived
   properties) is not shallow merely because its fields are public:
   `sm-n02`, `sm-n07`. The exemption is about the role, not the decorator:
   `sm-p14` is a `@dataclass` used as a service wrapper around a client, with
   pass-through methods and no data of its own, and stays positive. A plain
   class of getters and setters with no invariants (`sm-p02`) is not a data
   record either; an accessor class whose setters enforce invariants
   (`sm-n11`) is negative on its merits. A record *owns* its values; a view
   or proxy that holds another object and re-exposes that object's
   attributes (`OrderSummary` over `Order` in `sm-p12`) owns nothing, is not
   a record, and is scored like any other wrapper: it is negative only if
   it narrows, renames into a different abstraction, or computes.
2. **Implementations of a shared interface are exempt.** When the method
   set is dictated from outside (a `Protocol` or ABC the code base defines,
   a standard-library ABC, or a framework's dispatch convention), thin
   methods are the price of substitutability and the class is not flagged.
   Three negatives are genuinely thin and rest on this exemption alone:
   `sm-n06` (a project `Protocol`), `sm-n13` (framework view dispatched by
   HTTP verb) and `sm-n16` (`collections.abc.MutableSet`). `sm-n03`
   (`MutableMapping`) also implements a standard ABC but is negative on
   merit and does not need the exemption. Interface definitions themselves
   are exempt too (`sm-n12`). The exemption does not cover a subclass that
   overrides methods only to call `super()` (`sm-p11`): nothing external
   requires those overrides. Nor does it cover a forwarding implementer: a
   class that satisfies a `Protocol` or ABC only by forwarding every method
   to an injected instance of that same interface and adds nothing
   (`UserService` in `sm-p10`). The interface dictates the method set of
   real backends such as `sm-n06`, which owns the stored data; it does not
   require a pass-through layer on top of one.
3. Neither width nor body size is the criterion. Narrow classes can be
   shallow (`sm-p09`, `sm-p10`, `sm-p11`) and wide classes can be deep
   (`sm-n09`, `sm-n10`). Long method bodies can be pure boilerplate around
   a one-to-one forwarding call (`sm-p15`, `sm-p16`), and one-statement
   methods can be a deep interface when the work sits in private
   module-level helpers (`sm-n14`) or a private engine class (`sm-n15`) in
   the same file that exists only to serve the class: depth is what the
   class hides from its callers, wherever in the module it is written.
   These two are negative on merit, not by exemption.

## Dense-but-justified policy (exception-density)

Handler count alone never makes a module positive. A module with many
`except` clauses is negative when the clauses are an aggregation point or a
fixed idiom, namely:

- the **single top-level handler** of a program or request pipeline, where
  each clause maps a different exception type to a different outcome (exit
  status in `ed-n09`, HTTP status in `ed-n10`) and code below it does not
  catch;
- **optional-import fallbacks** at module import time (`ed-n11`);
- a **boundary translation** that collapses several low-level failures into
  one exception type for callers (`ed-n02`, `ed-n08`);
- **cleanup-and-reraise** handlers and `finally` blocks (`ed-n03`,
  `ed-n07`);
- a narrow `contextlib.suppress` of one expected exception that implements
  a defined "missing means nothing to do" result (`ed-n07`).

The count of `try` statements does not decide the label either: a single
`try` whose many clauses all produce the same fallback, in a function that
is not the program's aggregation point, is positive (`ed-p14`).

An **errors module** that only declares exception classes (`ed-n12`) is
negative: declarations are not handling. So is a module that defines a few
exception types and raises them for situations callers must answer
differently and that have no harmless default (`ed-n13`).

Conversely a module can be positive with few or no handlers:

- a blanket `except Exception: return None` around whole functions
  (`ed-p09`), or `contextlib.suppress(Exception)` around whole operations
  (`ed-p15`);
- an interface that raises for ordinary states such as absence, duplicates
  or out-of-range bounds that could be given defined behaviour (`ed-p04`,
  `ed-p06`, `ed-p10`), judged from the raising side with no callers shown
  (`ed-p06` is labelled by the book's own substring example);
- validation that rejects input it could normalise (`ed-p13`).

## Difficulty

- `easy`: the textbook form of the pattern; a careful reader needs no policy.
- `medium`: needs reading the bodies, or one of the policies above.
- `hard`: surface features point the wrong way (a narrow, annotated or
  long-bodied positive, a dense, wide or one-line-method negative, a
  raising-only positive or negative) or the label depends on an exemption
  or on a judgement of proportion. A shallow-module negative is `hard` by
  exemption only when it is genuinely thin; one that also has merit says
  "negative on merit" in its rationale and is `medium`.

## Design constraints

The corpus is built so that surface features do not separate the labels.
Type hints, dataclasses, locks, injected clocks, logging, private helpers,
method docstrings and trailing module-level callers appear under both
labels of both rules; file length, method-body size and docstring length
are deliberately inverted for several items; docstrings are plain and
neither admit a flaw nor argue a defence; several positives ship without an
in-file caller that demonstrates the problem.

Reference accuracies of trivial single-feature baselines, recomputed by
script over the files as shipped. For each of about 30 surface features per
rule (line, statement, `if`, `try`, `except`, `raise`, import, class,
function and docstring counts and lengths, public-method count and body
sizes, presence of helpers, callers, logging, `suppress`, `raise ... from`)
every threshold was tried in both directions; the best single feature
reaches 24/33 = 73% on shallow-module and 20/28 = 71% on exception-density.
Statements are counted per public non-dunder method of the unit, nested
statements included, docstring excluded.

| rule | baseline (predict positive when) | accuracy |
| --- | --- | --- |
| shallow-module | file has < 3 `if` statements or expressions (best threshold) | 24/33 = 73% |
| shallow-module | mean statements per public method < 2 | 23/33 = 70% |
| shallow-module | mean statements per public method < 2.9 (best threshold) | 23/33 = 70% |
| shallow-module | largest public method body < 8 statements (best threshold) | 23/33 = 70% |
| shallow-module | unit has >= 3 public non-dunder methods (best threshold) | 23/33 = 70% |
| shallow-module | unit has >= 6 public non-dunder methods | 21/33 = 64% |
| shallow-module | file has no `raise` statement | 22/33 = 67% |
| shallow-module | under 75% of public methods have a docstring (best threshold) | 22/33 = 67% |
| shallow-module | no private helper (method of the unit or module function) | 20/33 = 61% |
| shallow-module | longest docstring >= 3 lines (best threshold) | 19/33 = 58% |
| exception-density | file has >= 2 `try` statements (best threshold) | 20/28 = 71% |
| exception-density | file does not have exactly one `try` statement | 20/28 = 71% |
| exception-density | file has < 4 import statements (best threshold) | 20/28 = 71% |
| exception-density | longest docstring >= 3 lines, or >= 95 characters (best thresholds) | 18/28 = 64% |
| exception-density | file has >= 2 `except` clauses (best threshold) | 18/28 = 64% |
| exception-density | file has >= 6 `except` clauses | 17/28 = 61% |
| exception-density | file has no `if` (best threshold) | 17/28 = 61% |
| exception-density | file has >= 65 lines | 16/28 = 57% |
| exception-density | file has no `raise ... from` | 16/28 = 57% |
| exception-density | file defines >= 3 exception classes | 15/28 = 54% |
| exception-density | file does not use `contextlib.suppress` | 15/28 = 54% |

The majority-class rate is 52% (shallow-module) and 54%
(exception-density).
