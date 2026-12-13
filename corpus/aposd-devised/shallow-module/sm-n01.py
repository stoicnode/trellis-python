"""Per-client request throttling for the public API."""

import threading
import time
from collections import deque


class SlidingWindowLimiter:
    """Allows each client a fixed number of requests per time window."""

    def __init__(self, limit, window_seconds, clock=time.monotonic):
        self._limit = limit
        self._window = window_seconds
        self._clock = clock
        self._lock = threading.Lock()
        self._hits = {}
        self._calls_since_sweep = 0

    def allow(self, client_id):
        """Record a request; return False if the client is over its limit."""
        now = self._clock()
        with self._lock:
            hits = self._hits.get(client_id)
            if hits is None:
                hits = self._hits[client_id] = deque()
            self._drop_expired(hits, now)
            allowed = len(hits) < self._limit
            if allowed:
                hits.append(now)
            self._calls_since_sweep += 1
            if self._calls_since_sweep >= 1024:
                self._calls_since_sweep = 0
                for other_id in list(self._hits):
                    other_hits = self._hits[other_id]
                    self._drop_expired(other_hits, now)
                    if not other_hits:
                        del self._hits[other_id]
            return allowed

    def _drop_expired(self, hits, now):
        cutoff = now - self._window
        while hits and hits[0] <= cutoff:
            hits.popleft()
