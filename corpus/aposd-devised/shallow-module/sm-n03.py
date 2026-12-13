"""HTTP header storage for the lightweight test server."""

from collections.abc import MutableMapping


class HeaderMap(MutableMapping):
    """A mapping of header names to values that ignores name case."""

    def __init__(self, initial=None):
        self._store = {}
        if initial:
            self.update(initial)

    def __getitem__(self, name):
        _, values = self._store[name.lower()]
        return ", ".join(values)

    def __setitem__(self, name, value):
        self._store[name.lower()] = (name, [self._clean(value)])

    def __delitem__(self, name):
        del self._store[name.lower()]

    def __iter__(self):
        return (original for original, _ in self._store.values())

    def __len__(self):
        return len(self._store)

    def add(self, name, value):
        """Append a value to a header instead of replacing it."""
        key = name.lower()
        if key in self._store:
            self._store[key][1].append(self._clean(value))
        else:
            self[name] = value

    @staticmethod
    def _clean(value):
        text = str(value).strip()
        if "\r" in text or "\n" in text:
            raise ValueError("header values may not contain line breaks")
        return text
