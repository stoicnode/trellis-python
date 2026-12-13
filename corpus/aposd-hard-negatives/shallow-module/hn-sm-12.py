"""Exponential backoff for calls to the billing provider."""

import random


class Backoff:
    def __init__(self, base=0.2, cap=30.0, attempts=6, retry_on=(TimeoutError, ConnectionError), rng=random.random):
        self.attempts = attempts
        self._base = base
        self._cap = cap
        self._retry_on = tuple(retry_on)
        self._rng = rng

    def delay(self, attempt):
        return self._rng() * min(self._cap, self._base * 2 ** attempt)

    def retryable(self, error):
        return isinstance(error, self._retry_on)

    def schedule(self):
        return list(map(self.delay, range(self.attempts - 1)))


def call_with_backoff(fn, policy, sleep):
    for attempt in range(policy.attempts):
        try:
            return fn()
        except Exception as error:
            if attempt == policy.attempts - 1 or not policy.retryable(error):
                raise
            sleep(policy.delay(attempt))
