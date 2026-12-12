# APOSD detector iteration 3 of 5: design

Scope: `aposd.pass-through-method` only. Four role exemptions drop a forwarding finding when the method demonstrably contributes an abstraction of its own.
`aposd.pass-through-variable`, `aposd.pass-through-class` and every other kind are NOT changed (reasons in section 6).

Everything stays deterministic and offline: one new boolean callable fact (`hasDocstring`), one new ancestor lookup, no new parsing.

Evidence base: only `docs/research/aposd-evaluation/runs/iter2-on-expanded.json` (`kinds`, `tuneItems`) and the detector source. No checkout, no `data/` file and no held-out item was read. Claims that depend on lines an excerpt hides are marked "inferred" and must be confirmed by the re-score.

Expected tune result for `aposd.pass-through-method`:

| | TP | FP | FN | Precision | Recall | F1 |
| --- | --- | --- | --- | --- | --- | --- |
| Now | 38 | 15 | 1 | 0.72 | 0.97 | 0.83 |
| Expected | 37 | 2 | 2 | 0.95 | 0.95 | 0.95 |
| Floor (both inferred rules A and D miss) | 37 | 7 | 2 | 0.84 | 0.95 | 0.89 |

---

## 1. What the labels say

The 15 flagged-no items fall into six shapes. The 38 flagged-yes items were checked against each.

| Shape | Flagged-no items | Flagged-yes items of the same shape |
| --- | --- | --- |
| A. Override of an abstract slot whose body binds the slot to a free function or constructor | `flask:src/flask/json/tag.py:169`, `:187`, `:201`, `:215` (`to_python` -> `b64decode` / `Markup` / `UUID` / `parse_date`) | none |
| B. Module-level factory for a private class in the same file | `attrs:src/attr/validators.py:114` (`_InstanceOfValidator`, inferred), `:599` (`_MinLengthValidator`), `:633` (`_SubclassOfValidator`, inferred) | none |
| C. Domain-named operation on a private container attribute | `jinja:src/jinja2/compiler.py:741` (`self._param_def_block.pop()`), `jinja:src/jinja2/compiler.py:752` (`self._context_reference_stack.append(target)`), `jinja:src/jinja2/lexer.py:350` (`self._pushed.append(token)`), `pydantic:pydantic/_internal/_generate_schema.py:2791` (`self._definitions.get(ref)`), `jinja:src/jinja2/nodes.py:86` (`self.__dict__.copy()`) | one: `jinja:src/jinja2/compiler.py:755` (`self._context_reference_stack.pop()`) |
| D. Same-named `super()` forward that exists to carry a docstring | `sqlalchemy:lib/sqlalchemy/orm/context.py:276` (inferred body `return super().create_for_statement(statement, compiler, **kw)`) | none |
| E. Protocol implementation over a module function | `pydantic:pydantic/types.py:2506` (`base64.urlsafe_b64encode`) | `pydantic:pydantic/types.py:2455` (`base64.b64encode`), `flask:src/flask/json/provider.py:181` (`json.loads`) |
| F. Keyword-only public facade with a 190-line docstring | `attrs:src/attr/_next_gen.py:434` (`field`) | `flask:src/flask/helpers.py:200` (`url_for`) |

The strongest positive signal in the data, kept untouched: a forwarder whose name equals the callee's method name (`qsize`, `fileno`, `tell`, `isatty`, `start`, `append`, `pop`, `get`, `setdefault`, `generate_schema`, `add_notice_handler`, `push_theme`, `get_default_value`, `expire`, `get_execution_options`, `loads`, `url_for`) is label-yes in all 17 cases and label-no in none.

Signals that were tested and rejected because they do not separate the labels:

- Docstring presence: 9 of 15 FPs and about 20 of 38 TPs have one.
- "Overrides any workspace ancestor method": would drop the TPs `pydantic:pydantic/_internal/_schema_generation_shared.py:96`, `flask:src/flask/json/provider.py:181`, `pydantic:pydantic/types.py:2455` and (inferred) `jinja:src/jinja2/runtime.py:595`.
- "Renamed relative to the callee": 10 or more TPs are renames (`set_bucket`, `stop`, `_set`, `_parsetz`, `counter_schema`, `do_pprint`, `parse`, `from_dict`, ...).
- "Public function calling a private name": the TP `sqlalchemy:lib/sqlalchemy/testing/assertions.py:501` (`expect_raises` -> `_expect_raises`) has it.
- Comparing the wrapper's signature with a resolved callee's: `expect_raises` (TP) most likely differs from `_expect_raises` too, so it would trade a TP for the `field` FP.

Shapes E and F are left flagged. E is a contradictory label pair on byte-identical shapes; F has a labelled-yes twin. No deterministic condition separates them without naming the item.

---

## 2. The four exemptions

A forwarding callable (one with `fn.forward !== null`) gets no `aposd.pass-through-method` finding when it has one of these roles. The roles are checked in this order; the first match wins. Each is justified from the definition: a pass-through method adds no abstraction and its signature duplicates the callee's in an adjacent layer.

### A. `slot-implementation`

Conditions, all required:

1. `fn.classIndex !== null`.
2. `fn.forward.delegateKind === "function"` (the callee is a bare name: a free function or a constructor, not a method of another object).
3. Some resolved workspace ancestor of the class defines a method named `fn.name` whose `stub` fact is true (body is `pass`, `...`, docstring only, `raise NotImplementedError`, or abstract).

Why: the book excludes interfaces with several implementations from the pass-through rule (the same signature repeated across implementations of one interface is the point of the interface). Here the signature is dictated by the abstract slot, and the callee is not a neighbouring layer with the same interface: it has no receiver and no slot. The method's contribution is the binding of the slot to that function.

Why condition 2 is needed: with a `self.<attr>` delegate the collaborator repeats the same interface one layer down, which is the pass-through shape (`_schema_generation_shared.py:96`, labelled yes). Condition 3 must be "stub", not "defines": `jinja:src/jinja2/runtime.py:595` (`_to_iterator` -> `auto_aiter`) overrides a concrete base method (inferred) and is labelled yes.

Known limit, stated in the docs: `module.function(...)` callees (`base64.b64encode`, `json.loads`) have `delegateKind: "other"` and stay flagged. The labels there are split 2 yes / 1 no.

### B. `private-class-factory`

Conditions, all required:

1. `fn.classIndex === null` (module-level function; nested functions never forward).
2. `fn.forward.delegateKind === "function"`.
3. `fn.forward.target` is the name of a class defined at module level in the same file (`cls.parentCallable === null`), and that name starts with `_`.

Why: the function is the only supported way to construct a type the module hides. It is the interface; the class is the implementation. Nothing is duplicated between two exposed layers.

Not exempt, by design: a factory for a public class (`packaging:src/packaging/version.py:109`, `parse` -> `Version`, labelled yes: both are exposed, one is redundant) and a forward to a private function (`assertions.py:501`, labelled yes).

### C. `container-operation`

Conditions, all required:

1. `fn.forward.delegateKind === "self-attribute"`.
2. `fn.forward.delegate.split(".")` has exactly two segments and the second starts with `_` (one private attribute of the receiver; `__dict__` qualifies).
3. The last dotted segment of `fn.forward.target` is in `CONTAINER_METHODS`.
4. `fn.name` differs from that segment.

`CONTAINER_METHODS` (methods of `list`, `dict`, `set`, `deque` only):
`append`, `appendleft`, `extend`, `insert`, `pop`, `popleft`, `popitem`, `remove`, `discard`, `add`, `clear`, `copy`, `get`, `setdefault`, `update`, `keys`, `values`, `items`, `index`, `count`.

Why: the attribute is hidden state used as a data structure, not a collaborator with an interface of its own. A differently named method (`push`, `pop_parameter_definitions`, `get_schema_from_ref`, `save`) defines the class's vocabulary over that state, which is information hiding. When the name is the same as the container method (`rich:rich/containers.py:59` `append`, `:108` `pop`; `flask:src/flask/ctx.py:68` `get`, `:93` `setdefault`, all labelled yes) the class re-exports the container's interface, which is the pass-through shape, so condition 4 keeps those flagged. `set`, `start`, `stop`, `close`, `read`, `write` are deliberately not in the list: they are collaborator methods (`rich:rich/live.py:31` `self.done.set()` is labelled yes).

Cost: `jinja:src/jinja2/compiler.py:755` (labelled yes) becomes unflagged. Its two siblings in the same file with the same shape (`:741`, `:752`) are labelled no; the rule follows the majority.

### D. `documented-super`

Conditions, all required:

1. `fn.forward.delegateKind === "super"`.
2. `fn.forward.target === "super()." + fn.name`.
3. `fn.hasDocstring` (new fact).

Why: there is no second layer, only the same method one class up. The override exists to restate the inherited contract for this subclass. An undocumented same-named `super()` forward is dead code and stays flagged.

Evidence is one item and its body is inferred. No labelled-yes item has a `super` delegate. Report this role's removed-flag count separately in the run notes so a later iteration can revert it alone.

---

## 3. Edits

### `src/python/aposd-syntax.ts`

Next to `bodyAfterDocstring`, add and export:

```ts
/** Whether the body opens with a docstring statement. */
export function hasDocstring(body: Node | undefined): boolean {
	const first = statementsOf(body)[0];
	return first !== undefined && isDocstring(first);
}
```

### `src/python/aposd-fact-types.ts`

`CallableFact`: add `/** The body opens with a docstring. */ hasDocstring: boolean;` after `returnAnnotation`.

### `src/python/aposd-facts.ts`

`addFunction`: set `hasDocstring: hasDocstring(body),` in the pushed fact (import it from `./aposd-syntax.ts`). No other change; `forward` is still computed for every candidate so `aposd.pass-through-class` sees the same forwarders.

Then `grep -rn "returnAnnotation:" src` and add `hasDocstring` to any hand-built `CallableFact` literal (tests, fixtures) so `tsc` passes.

### `src/metrics/aposd-bases.ts`

Add and export:

```ts
/** Whether any workspace ancestor declares `name` as a stub (an abstract slot). */
export function ancestorDeclaresStub(index: ClassIndex, ref: ClassRef, name: string): boolean {
	return index
		.ancestry(ref)
		.resolved.some((ancestor) => methodsOf(ancestor).some((fn) => fn.name === name && fn.stub));
}
```

### New file `src/metrics/aposd-forward-roles.ts`

Keeps `aposd-forwarding.ts` under the size gate. Header comment: `/** Roles that make a forwarding body an abstraction of its own, so it is not a pass-through method. */`

```ts
export type ForwardRole =
	| "slot-implementation"
	| "private-class-factory"
	| "container-operation"
	| "documented-super";

export const FORWARD_ROLES: readonly ForwardRole[] = [ /* the four, in this order */ ];

export function forwardRole(file: AposdFile, fn: CallableFact, index: ClassIndex): ForwardRole | null
```

Implement as four small private predicates (`implementsSlot`, `buildsPrivateClass`, `namesContainerOperation`, `documentsSuper`), each taking what it needs and each under about 10 lines, with `CONTAINER_METHODS` as a module-level `Set`. `forwardRole` returns null when `fn.forward === null`. For role A build the `ClassRef` as `{ file, cls: file.facts.classes[fn.classIndex] }` and return false when the class is undefined (`noUncheckedIndexedAccess`).

### `src/metrics/aposd-forwarding.ts`

- `forwardingFindings`: change the method filter to
  `.filter((fn) => fn.forward !== null && forwardRole(file, fn, index) === null)`.
- `methodFinding` facts: replace the `exemptions` string with
  `"dunder methods, decorated callables, bare zero-parameter calls and role exemptions (slot-implementation, private-class-factory, container-operation, documented-super) are skipped"`, and add `hasDocstring: fn.hasDocstring`.
- `classLevelFindings`, `dominantDelegate`, `classFinding`: no change. `aposd.pass-through-class` keeps counting every forwarder, exempt or not, so its tune numbers do not move.

### Not edited

`src/metrics/aposd-types.ts` (no threshold), `src/metrics/aposd.ts` (metric still counts findings), `src/research/gold-candidates.ts` (reads the flag from the finding at the method's start line; candidates are generated independently of the flag).

---

## 4. Tests

### `src/python/aposd-facts.test.ts`

New "records whether a callable opens with a docstring": `def a():\n    """Doc."""\n    return 1` -> `hasDocstring: true`; `def b():\n    return 1` -> `false`; `def c():\n    x = 1\n    """not first"""` -> `false`.

### `src/metrics/aposd.test.ts`, new `describe("aposd pass-through method roles")`

Use `findings` / `kind` from `aposd-fixtures.ts`; assert on `facts.name` lists of `aposd.pass-through-method`.

1. "does not flag an abstract slot bound to a free function": one file with
   `class Tag:` / `def to_python(self, value):` / `raise NotImplementedError`, and
   `class UuidTag(Tag):` / `def to_python(self, value):` / `return UUID(value)` -> names `[]`.
2. "still flags an override that forwards to a collaborator or overrides a concrete method": same `Tag`, plus `class Proxy(Tag):` with `to_python` -> `return self._inner.to_python(value)`; plus `class Base:` with `def conv(self, v): return iter(v)` and `class Child(Base):` with `def conv(self, v): return make(v)` -> names sorted `["conv", "to_python"]`. (`Base.conv` itself calls the builtin `iter`, so it is not a forwarder.)
3. "resolves the abstract slot across files": `Tag` in `a.py`, `UuidTag(Tag)` in `b.py` -> `[]`.
4. "does not flag a module-level factory for a private class": `class _MinLen:` with an `__init__(self, n)`, and `def min_len(length):` with a docstring and `return _MinLen(length)` -> `[]`.
5. "still flags a factory for a public class or a forward to a private function": `class Version: ...`, `def parse(v): return Version(v)`, `def expect(a, b=True): return _expect(a, b=b)` -> `["expect", "parse"]`.
6. "does not flag a domain-named operation on a private container": class with `def push(self, token): self._pushed.append(token)`, `def pop_frame(self): self._stack.pop()`, `def lookup(self, ref): return self._defs.get(ref)`, `def save(self): return self.__dict__.copy()` -> `[]`.
7. "still flags a re-exported container method, a public attribute and a collaborator method": class with `def append(self, item): self._items.append(item)`, `def push(self, item): self.items.append(item)`, `def stop(self): self._done.set()`, `def add_to(self, x): self._a.b.append(x)` -> `["add_to", "append", "push", "stop"]`.
8. "does not flag a documented same-named super forward": `class Child(Base):` with `def build(self, a, **kw):` + docstring + `return super().build(a, **kw)` -> `[]`.
9. "still flags an undocumented or differently named super forward": `def build(self, a): return super().build(a)` and, in another class, `def make(self, a):` + docstring + `return super().build(a)` -> `["build", "make"]`.
10. "keeps exempt forwarders in the pass-through class count": class with three methods `push`, `put`, `stash`, each `self._q.append(x)` -> no `aposd.pass-through-method`, one `aposd.pass-through-class` with `dominantDelegateCount: 3`.

Existing tests: "flags a method that only forwards its parameters to a delegate" must pass unchanged (same-named methods on `self._inner`). If any existing fixture uses a container method name under a different method name on a private attribute, change the fixture's callee name to a non-container one (for example `run`) rather than weakening the rule.

Run `bun test src/metrics src/python` then `bun run check:all`. Update golden snapshots only if they contain the `exemptions` string or callable facts.

---

## 5. Docs

- `docs/aposd-review.md` line 24 (`aposd.pass-through-method` row), append to the "Skipped" list: "an override of a stub (abstract) method in a workspace base class whose body calls a bare function or constructor; a module-level factory for a `_private` class of the same file; a differently named method that calls a `list`/`dict`/`set`/`deque` method on one private `self._attr`; and a documented, same-named `super()` forward". Add one sentence after the table or in the existing limits paragraph: "`module.function(...)` callees inside protocol implementations stay flagged; the labelled evidence is split."
- `SPEC.md`, in the `trellis.aposd` paragraph near line 808 (after the `aposd.exception-density` sentence), add: "`aposd.pass-through-method` skips forwarders with a role of their own: an abstract-slot implementation bound to a free function, a factory for a private class, a domain-named operation on a private container attribute, and a documented same-named `super()` forward."
- `CHANGELOG.md` `[Unreleased]` / `### Changed`, new bullet: "APOSD pass-through methods no longer flag four forwarding roles (`slot-implementation`, `private-class-factory`, `container-operation`, `documented-super`); `aposd.pass-through-class` still counts every forwarder. Callable facts gained `CallableFact.hasDocstring`; the finding facts gained `hasDocstring`."
- Run note for the evaluation log: per-role count of removed flags corpus-wide (expected total well under the 514 now flagged; the number is unknown without a checkout and must be reported, not assumed).

---

## 6. Expected tune effect

### Flags removed, label no (13)

- Role A (4, ancestor stub inferred): `flask:src/flask/json/tag.py:169:aposd.pass-through-method:`, `flask:src/flask/json/tag.py:187:aposd.pass-through-method:`, `flask:src/flask/json/tag.py:201:aposd.pass-through-method:`, `flask:src/flask/json/tag.py:215:aposd.pass-through-method:`.
- Role B (3; the body of `:114` and `:633` is on a hidden line, inferred): `attrs:src/attr/validators.py:114:aposd.pass-through-method:`, `attrs:src/attr/validators.py:599:aposd.pass-through-method:`, `attrs:src/attr/validators.py:633:aposd.pass-through-method:`.
- Role C (5, all visible in the excerpts): `jinja:src/jinja2/compiler.py:741:aposd.pass-through-method:`, `jinja:src/jinja2/compiler.py:752:aposd.pass-through-method:`, `jinja:src/jinja2/lexer.py:350:aposd.pass-through-method:`, `pydantic:pydantic/_internal/_generate_schema.py:2791:aposd.pass-through-method:`, `jinja:src/jinja2/nodes.py:86:aposd.pass-through-method:`.
- Role D (1, body inferred): `sqlalchemy:lib/sqlalchemy/orm/context.py:276:aposd.pass-through-method:`.

### Flags removed, label yes (1)

- Role C: `jinja:src/jinja2/compiler.py:755:aposd.pass-through-method:`.

### Flags kept, label no (2, accepted)

- `pydantic:pydantic/types.py:2506:aposd.pass-through-method:` (identical shape to the yes item `:2455`).
- `attrs:src/attr/_next_gen.py:434:aposd.pass-through-method:`.

### Flags kept, label yes (37)

All other flagged-yes items. The ones closest to a rule boundary, to verify in the re-score:

- `jinja:src/jinja2/runtime.py:595` (override, function callee; kept only because the ancestor method is concrete, inferred).
- `pydantic:pydantic/_internal/_schema_generation_shared.py:96`, `flask:src/flask/json/provider.py:181`, `pydantic:pydantic/types.py:2455` (overrides of stubs, callee not a bare name).
- `packaging:src/packaging/version.py:109`, `jinja:src/jinja2/filters.py:733`, `:1369` (function callee, no class; target not a private local class).
- `sqlalchemy:lib/sqlalchemy/testing/assertions.py:501` (private function target, not a class).
- `rich:rich/containers.py:59`, `:108`, `flask:src/flask/ctx.py:68`, `:93`, `dateutil:src/dateutil/zoneinfo/__init__.py:54` (container method under the same name).
- `rich:rich/_stack.py:14` (`self.append`, delegate is the receiver itself, `delegateKind: "other"`).
- `rich:rich/live.py:31`, `rich:rich/status.py:85`, `sqlalchemy:lib/sqlalchemy/util/queue.py:248` (collaborator methods, not container methods).

### If the re-score disagrees

- A flask `tag.py` item still flagged: check that `JSONTag.to_python` has `stub: true` and that `JSONTag` resolves to exactly one workspace class. Do not relax condition 3 to "defines"; that drops `runtime.py:595`.
- `context.py:276` still flagged: its body is not a same-named `super()` call. Leave it and keep the rule.
- Any flagged-yes item other than `compiler.py:755` becomes unflagged: that is a bug in the implementation, not a tuning question. Fix it before reporting.
- Held-out numbers are read from the summary only. Do not adjust any rule after seeing them.

### Kinds deliberately left alone

- `aposd.pass-through-method` false negative `sqlalchemy:lib/sqlalchemy/ext/asyncio/session.py:1730` (`@property` returning `self._proxied.deleted`): it is an attribute read, not a call. A property-delegation rule would add a new flag class to the highest-volume rule on the strength of one label. Not added.
- `aposd.pass-through-variable`: tune is 46 TP / 0 FP / 1 FN. The FN `pydantic:pydantic/main.py:1411:aposd.pass-through-variable:exclude_none` sits behind an opaque decorator and a keyword re-pass into a 15-parameter method; chasing it means loosening chain resolution, which is the direction that produced false positives in iteration 1. Held-out precision is 0.57 on 7 flags (3 FP) but those items may not be inspected and no tune item shows the failure, so there is nothing to design against. No change. If a later tune expansion surfaces flagged-no items, revisit then.
- `aposd.pass-through-class`: unchanged by construction (forward facts untouched; test 10 pins it).
