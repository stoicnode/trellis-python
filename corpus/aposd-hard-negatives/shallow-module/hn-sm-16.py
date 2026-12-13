"""Request deadlines propagated through the RPC layer."""

import time


class Deadline:
    def __init__(self, budget_seconds, clock=time.monotonic):
        self._clock = clock
        self._expires_at = clock() + budget_seconds

    def remaining(self):
        return max(0.0, self._expires_at - self._clock())

    def expired(self):
        return self._clock() >= self._expires_at

    def timeout_for(self, ceiling):
        return min(ceiling, self.remaining())

    def header(self):
        return {"grpc-timeout": f"{int(self.remaining() * 1000)}m"}

    def child(self, fraction=0.9):
        return Deadline(self.remaining() * fraction, self._clock)
