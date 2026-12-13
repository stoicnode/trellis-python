"""In-process cache for rendered page fragments."""

import threading


class FragmentCache:
    """Stores rendered fragments by key for the lifetime of the process."""

    def __init__(self):
        self._entries = {}
        self._lock = threading.RLock()

    def acquire(self):
        self._lock.acquire()

    def release(self):
        self._lock.release()

    def has(self, key):
        return key in self._entries

    def get(self, key):
        return self._entries[key]

    def get_or_default(self, key, default=None):
        return self._entries.get(key, default)

    def put(self, key, fragment):
        self._entries[key] = fragment

    def put_if_absent(self, key, fragment):
        return self._entries.setdefault(key, fragment)

    def remove(self, key):
        del self._entries[key]

    def clear(self):
        self._entries.clear()

    def size(self):
        return len(self._entries)

    def keys(self):
        return list(self._entries.keys())

    def items(self):
        return list(self._entries.items())
