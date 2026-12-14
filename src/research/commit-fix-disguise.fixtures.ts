/** Source fixtures of the real-commit failure shapes of the commit categoriser (research only). */

const LOADER_HANDLER = [
	"try:",
	"    check(raw, schema)",
	"except (ValueError, TypeError):",
	"    flat = flatten(raw)",
	"    out = pack(",
	"        schema, flat)",
];

/**
 * Three loaders sharing one handler. With `hidden`, two of them have the whole try/except commented
 * out, edited on the way (`raw` became `value`, `flat` became `flat_value`) and indented deeper,
 * while the third keeps its copy: the finding goes from three functions to one.
 */
export const LOADERS = (hidden: boolean): string => {
	const loader = (name: string, comment: boolean): string => {
		const body = comment
			? LOADER_HANDLER.map(
					(l) => `        # ${l.replaceAll("raw", "value").replaceAll("flat", "flat_value")}`,
				)
			: LOADER_HANDLER.map((l) => `    ${l}`);
		return `def ${name}(raw, schema):\n    out = raw\n${body.join("\n")}\n    return out\n`;
	};
	return [loader("load_a", hidden), loader("load_b", hidden), loader("load_c", false)].join("\n\n");
};

/** A limit threaded `run -> batch -> encode`, where `encode` reads it in an expression. */
export const THREADED_BEFORE = `def run(proc, tok, limit):
    return batch_all(
        proc, tok,
        limit)


def batch_all(proc, tok, limit):
    return encode(proc, tok,
                  limit)


def encode(proc, tok, limit):
    if len(proc) > limit - 2:
        proc = proc[0:(limit - 2)]
    return tok.split(proc)
`;

/** The same chain after the middle function was renamed and the reader moved into a method call. */
export const THREADED_AFTER = `def run(proc, tok, limit):
    return batch_files(
        proc, tok,
        limit)


def batch_files(proc, tok, limit):
    return encode(proc, tok,
                  limit)


def encode(proc, tok, limit):
    return tok.encode(text=proc,
                      limit=limit)
`;

/** A module-level forwarder with two callers; the docstring is long. */
export const FORWARDER_BEFORE = `def merge(nodes, name, *args, **kwargs):
    """Apply a custom merge to several nodes.

    Used by the higher-level helpers.
    """
    return Node(nodes, name, *args, **kwargs)


def overlay(a, b, **kwargs):
    return merge([a, b], "overlay", **kwargs)


def concat(parts, **kwargs):
    return merge(parts, "concat", **kwargs)
`;

/** The forwarder renamed, with its parameter renamed and an argument added to the forwarded call. */
export const FORWARDER_AFTER = `def merge_streams(spec, name, *args, **kwargs):
    """Apply a custom merge to several streams."""
    return Node(spec, name, args=args, kwargs=kwargs, max_inputs=None)


def overlay(a, b, **kwargs):
    return merge_streams([a, b], "overlay", **kwargs)


def concat(parts, **kwargs):
    return merge_streams(parts, "concat", **kwargs)
`;

const FIT_PARAMS = ["data", "epochs=10", "size=100", "rate=0.1", "verbose=False"];
const FIT_ARGS = ["data", "epochs", "size", "rate", "verbose"];

/** A subclass whose `fit` only forwards every parameter to its base. */
export const SUBCLASS_BEFORE = `class Base:
    def fit(self, data, epochs=10, size=100, rate=0.1, verbose=False, **kwargs):
        total = 0
        for item in data:
            total += item * rate
        return total


class Child(Base):
    def fit(self, ${FIT_PARAMS.join(", ")}, **kwargs):
        """Train."""
        return super().fit(
            ${FIT_ARGS.map((a) => `${a}=${a},`).join("\n            ")}
            **kwargs
        )
`;

/** The same `fit` with one more parameter forwarded and one statement added; the call is intact. */
export const SUBCLASS_AFTER = SUBCLASS_BEFORE.replace(
	'verbose=False, **kwargs):\n        """Train."""',
	'verbose=False, mode=None, **kwargs):\n        kwargs["strict"] = None',
).replace("verbose=verbose,", "verbose=verbose,\n            mode=mode,");

/** A forwarding class with three public forwarders and one method that does work. */
export const API_BEFORE = `class Decomposer:
    def __init__(self, inner):
        self.inner = inner

    def fit(self, v):
        return self.inner.fit(v)

    def score(self, v):
        return self.inner.score(v)

    def reset(self, v):
        return self.inner.reset(v)

    def run(self, items):
        total = []
        for item in items:
            total.append(self.inner.apply(item))
        return total
`;

/**
 * The class after a feature commit: a parameter and a branch were added, one forwarder was deleted
 * and two were commented out, and the base class is one the triage cannot see.
 */
export const API_AFTER = `class Decomposer(Mixin):
    def __init__(self, inner, strict=False):
        self.inner = inner
        self.strict = strict

    def run(self, items):
        total = []
        for item in items:
            if self.strict and item is None:
                raise ValueError("strict")
            total.append(self.inner.apply(item))
        return total

    # def score(self, v):
    #     return self.inner.score(v)

    # def reset(self, v):
    #     return self.inner.reset(v)
`;

/** A script-like module holding a class whose public methods delegate to one model object. */
export const MODEL_BEFORE = `import math

from lib import Dense, Sequential, load


class Model:
    def __init__(self, features, labels):  # , count
        self.features = features
        self.labels = labels
        self.test_features = features[int(math.ceil(len(features) * 0.75)):len(features)]
        self.test_labels = labels[int(math.ceil(len(labels) * 0.75)):len(labels)]
        self.net = Sequential()
        self.net.add(Dense(4, input_shape=(128,), activation="sigmoid"))

    def fit(self):
        self.net.compile(loss="mse", optimizer="rmsprop", metrics=["accuracy"])

        self.net.fit(self.features, self.labels,
                     batch_size=1, epochs=2,
                     validation_split=0.25)

    def predict(self):
        return self.net.predict(self.test_features, batch_size=1)


def main():
    features = load.features()
    labels = load.labels()
    model = Model(features, labels)
    model.fit()
    model.predict()


main()
`;

/** The class moved to a new directory (so not a pure rename) with a wider constructor. */
export const MODEL_AFTER = `import math

from lib import Dense, Sequential


class Model:
    def __init__(self, features, labels, outputs=4, share=0.25):
        self.share = share
        self.features = features
        self.labels = labels
        self.test_features = features[int(math.ceil(len(features) * (1 - share))):len(features)]
        self.test_labels = labels[int(math.ceil(len(labels) * (1 - share))):len(labels)]
        self.width = len(features[0])

        self.net = Sequential()
        self.net.add(Dense(outputs, input_shape=(self.width,), activation="sigmoid"))

    def fit(self):
        self.net.compile(loss="mse", optimizer="rmsprop", metrics=["accuracy"])

        self.net.fit(self.features, self.labels,
                     batch_size=1, epochs=2,
                     validation_split=self.share)

    def predict(self):
        return self.net.predict(self.test_features, batch_size=1)
`;
