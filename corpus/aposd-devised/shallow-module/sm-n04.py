"""Bounded cache for resolved geocoding lookups."""

import threading
import time
from collections import OrderedDict

_MISSING = object()


class ExpiringCache:
    """A size-bounded cache whose entries expire after a fixed lifetime.

    When the cache is full the least recently used entry is discarded.
    """

    def __init__(self, capacity=1024, lifetime_seconds=300.0, clock=time.monotonic):
        self._capacity = max(1, capacity)
        self._lifetime = lifetime_seconds
        self._clock = clock
        self._lock = threading.Lock()
        self._entries = OrderedDict()

    def get(self, key, default=None):
        """Return the live value stored for key, or default."""
        now = self._clock()
        with self._lock:
            entry = self._entries.get(key, _MISSING)
            if entry is _MISSING:
                return default
            value, expires_at = entry
            if expires_at <= now:
                del self._entries[key]
                return default
            self._entries.move_to_end(key)
            return value

    def put(self, key, value):
        """Store value for key, evicting old entries as needed."""
        now = self._clock()
        with self._lock:
            self._entries[key] = (value, now + self._lifetime)
            self._entries.move_to_end(key)
            if len(self._entries) > self._capacity:
                expired = [k for k, (_, expires_at) in self._entries.items() if expires_at <= now]
                for k in expired:
                    del self._entries[k]
                while len(self._entries) > self._capacity:
                    self._entries.popitem(last=False)


def cached_lookup(cache, resolver, address):
    """Resolve an address, asking the resolver only on a cache miss."""
    key = " ".join(address.lower().split())
    location = cache.get(key)
    if location is None:
        location = resolver(key)
        cache.put(key, location)
    return location
