/** Source fixtures of the rule-gap tests of the commit categoriser (research only). */

/** A reader whose try/except was commented out instead of being consolidated. */
export const COMMENTED_READER = (i: number): string => `def read_${i}(path):
    # try:
    #     with open(path) as handle:
    #         return handle.read()
    # except OSError:
    #     log("failed")
    #     return None
    return open(path).read()
`;

/** A parameter threaded `a -> b -> c`, where `c` reads it. */
export const CHAIN_OF = (a: string, b: string, c: string): string => `def ${a}(cfg, v):
    return ${b}(cfg, v)


def ${b}(cfg, v):
    return ${c}(cfg, v)


def ${c}(cfg, v):
    return cfg.get(v)
`;

/** A caller of the chain root in another file. */
export const APP = (root: string): string => `from c import ${root}


def main(cfg):
    return ${root}(cfg, 1)
`;

/** A class whose lookups optionally go through a cache (private code added, interface unchanged). */
export const CACHE_CLASS = (cached: boolean): string => `class Store:
    def __init__(self, db):
        self.db = db
${cached ? "        self._cache = {}\n" : ""}
    def get(self, key):
        return ${cached ? "self._lookup(key)" : "self.db.get(key)"}

    def put(self, key, value):
        return self.db.put(key, value)
${
	cached
		? `
    def _fill(self, key):
        found = self.db.get(key)
        if found is None:
            return None
        self._cache[key] = found
        return found

    def _lookup(self, key):
        if key in self._cache:
            return self._cache[key]
        hit = self._fill(key)
        if hit is None:
            self._cache[key] = None
        return hit

    def _evict(self):
        for key in list(self._cache):
            if self._cache[key] is None:
                del self._cache[key]
        return len(self._cache)
`
		: ""
}`;

/** The caching of {@link CACHE_CLASS} through public helper methods (the interface grows). */
export const CACHE_PUBLIC = CACHE_CLASS(true)
	.replace(/def _(\w+)/g, "def $1")
	.replace(/self\._(fill|lookup)/g, "self.$1");

/** A class with `n` public forwarders to its delegate. */
export const DEEP_CLASS = (n: number): string => `class Wide:
    def __init__(self, x):
        self.x = x
${Array.from({ length: n }, (_, i) => `\n    def f${i}(self, v):\n        return self.x.f${i}(v)\n`).join("")}`;

/** `n` lazy loaders that import an optional extension under a bare except. */
export const BARE_LOADERS = (n: number): string =>
	`${Array.from({ length: n }, (_, i) => `def _load_${i}():\n    try:\n        import ext_${i}\n        return ext_${i}\n    except:\n        return None\n`).join("\n\n")}\n`;

/** Real work with no handlers. */
export const CORE = `
def compute(items):
    total = 0
    for item in items:
        if item > 0:
            total += item
    return total


def summarise(items):
    best = None
    for item in items:
        if best is None or item > best:
            best = item
    return best
`;

/** The base class of the super() fixture, in a file the commit never touches. */
export const SUPER_BASE = `class Base:
    def step(self, x):
        out = []
        for i in x:
            if i:
                out.append(i * 2)
        return out
`;

/** A child that overrides one method only to call `super()` (or does not override it). */
export const SUPER_CHILD = (override: boolean): string => `from base import Base


class Child(Base):
    def extra(self, x):
        return len(x)
${override ? "\n    def step(self, x):\n        return super().step(x)\n" : ""}
    def total(self, x):
        return sum(self.step(x))
`;

export const SUPER_USE = `

def use(c, x):
    return c.step(x), c.extra(x)
`;
