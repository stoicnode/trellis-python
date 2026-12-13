"""Leases that let one worker at a time process a shard."""

import threading
import time


class LeaseTable:
    """Grants time-limited, exclusive ownership of named resources."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._leases = {}
        self._next_token = 1

    def acquire(self, resource, owner, ttl):
        """Return a fencing token if owner now holds resource, else None.

        A holder that asks again extends its lease and keeps its token.
        """
        now = self._clock()
        with self._lock:
            lease = self._live_lease(resource, now)
            if lease is None:
                token = self._next_token
                self._next_token += 1
            elif lease[0] == owner:
                token = lease[1]
            else:
                return None
            self._leases[resource] = (owner, token, now + ttl)
            return token

    def release(self, resource, owner):
        """Give up resource if owner still holds it."""
        with self._lock:
            lease = self._leases.get(resource)
            if lease is not None and lease[0] == owner:
                del self._leases[resource]

    def holder(self, resource):
        """Return the current owner of resource, or None."""
        with self._lock:
            lease = self._live_lease(resource, self._clock())
            return None if lease is None else lease[0]

    def _live_lease(self, resource, now):
        lease = self._leases.get(resource)
        if lease is not None and lease[2] <= now:
            del self._leases[resource]
            return None
        return lease


class ShardCoordinator:
    """Decides which worker processes each shard."""

    def __init__(self, table):
        self._table = table

    def acquire_shard(self, shard, worker, ttl):
        """Return a fencing token if worker now holds shard, else None."""
        return self._table.acquire(shard, worker, ttl)

    def release_shard(self, shard, worker):
        self._table.release(shard, worker)
