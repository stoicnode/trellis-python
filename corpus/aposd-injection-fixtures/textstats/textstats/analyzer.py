"""Word and sentence statistics over a block of text."""
import re

WORD = re.compile(r"[A-Za-z']+")


class Document:
    def __init__(self, text):
        self.text = text

    def words(self, lowercase=True):
        found = WORD.findall(self.text)
        return [w.lower() for w in found] if lowercase else found


class Analyzer:
    def __init__(self, stop_words=()):
        self.stop_words = set(stop_words)
        self.cache = {}

    def counts(self, doc, *, include_stop=False):
        key = (id(doc), include_stop)
        if key in self.cache:
            return self.cache[key]
        result = {}
        for word in doc.words():
            if include_stop or word not in self.stop_words:
                result[word] = result.get(word, 0) + 1
        self.cache[key] = result
        return result

    def top(self, doc, n=3):
        ranked = sorted(self.counts(doc).items(), key=lambda kv: (-kv[1], kv[0]))
        return [word for word, _ in ranked[:n]]

    def sentences(self, doc):
        parts = re.split(r"[.!?]+", doc.text)
        return [p.strip() for p in parts if p.strip()]

    def average_length(self, doc):
        words = doc.words()
        if not words:
            return 0.0
        return sum(len(w) for w in words) / len(words)

    def longest(self, doc, minimum=1):
        candidates = [w for w in doc.words() if len(w) >= minimum]
        if not candidates:
            return None
        return max(candidates, key=lambda w: (len(w), w))

    def summary(self, doc):
        return {
            "words": len(doc.words()),
            "sentences": len(self.sentences(doc)),
            "average": round(self.average_length(doc), 2),
        }
