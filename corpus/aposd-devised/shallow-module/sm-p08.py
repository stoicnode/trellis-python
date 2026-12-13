"""Retry settings for calls to the pricing service."""

import time


class RetryPolicy:
    """Describes how a failed pricing call should be retried.

    The delay starts at initial_delay and is multiplied by multiplier after
    each attempt, up to max_delay.
    """

    def __init__(self, max_attempts=3, initial_delay=0.5, multiplier=2.0, max_delay=30.0,
                 retryable_errors=(ConnectionError, TimeoutError), clock=time.monotonic):
        self.max_attempts = max_attempts
        self.initial_delay = initial_delay
        self.multiplier = multiplier
        self.max_delay = max_delay
        self.retryable_errors = retryable_errors
        self.attempts_made = 0
        self.current_delay = initial_delay
        self.clock = clock
        self.started_at = clock()

    def elapsed(self):
        """Return the seconds since the policy was created or last reset."""
        return self.clock() - self.started_at

    def record_attempt(self):
        """Count one attempt."""
        self.attempts_made += 1

    def has_attempts_left(self):
        """Return True if another attempt is allowed."""
        return self.attempts_made < self.max_attempts

    def is_retryable(self, error):
        """Return True if the error is one of the retryable types."""
        return isinstance(error, self.retryable_errors)

    def get_delay(self):
        """Return the delay to sleep before the next attempt."""
        return self.current_delay

    def advance_delay(self):
        """Grow the delay for the following attempt."""
        self.current_delay = min(self.current_delay * self.multiplier, self.max_delay)

    def reset(self):
        """Return the policy to its initial state so it can be reused."""
        self.attempts_made = 0
        self.current_delay = self.initial_delay
        self.started_at = self.clock()


def fetch_price(client, sku, policy):
    """Fetch the price of a SKU, retrying according to the policy."""
    policy.reset()
    while True:
        policy.record_attempt()
        try:
            return client.price_for(sku)
        except Exception as error:
            if not policy.is_retryable(error) or not policy.has_attempts_left():
                raise
            time.sleep(policy.get_delay())
            policy.advance_delay()
