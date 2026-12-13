"""Retrying of calls to services that fail transiently."""

import logging
import random
import time

logger = logging.getLogger(__name__)

TRANSIENT_ERRORS = (ConnectionError, TimeoutError)


def call_with_retry(operation, attempts=5, base_delay=0.2, max_delay=10.0,
                    transient=TRANSIENT_ERRORS, sleep=time.sleep):
    """Call operation(), retrying transient failures with exponential backoff.

    The delay doubles after each failure up to max_delay, with jitter.
    """
    if attempts < 1:
        raise ValueError("attempts must be at least 1")
    delay = base_delay
    for attempt in range(1, attempts + 1):
        try:
            return operation()
        except transient as error:
            if attempt == attempts:
                raise
            pause = random.uniform(delay / 2, delay)
            logger.info("attempt %d/%d failed (%s); retrying in %.2fs",
                        attempt, attempts, error, pause)
            sleep(pause)
            delay = min(delay * 2, max_delay)


def retrying(attempts=5, base_delay=0.2, max_delay=10.0, transient=TRANSIENT_ERRORS):
    """Decorator form of call_with_retry()."""
    def decorate(function):
        def wrapper(*args, **kwargs):
            return call_with_retry(
                lambda: function(*args, **kwargs),
                attempts=attempts,
                base_delay=base_delay,
                max_delay=max_delay,
                transient=transient,
            )
        wrapper.__name__ = getattr(function, "__name__", "wrapper")
        wrapper.__doc__ = function.__doc__
        return wrapper
    return decorate
