from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_EVEN, Decimal

from .rates import RateFeed

MINOR_UNITS = {"EUR": 2, "USD": 2, "GBP": 2, "JPY": 0, "KWD": 3, "CHF": 2}


class UnknownCurrency(Exception):
    pass


class StaleRate(Exception):
    def __init__(self, pair, age):
        super().__init__(f"{pair} rate is {age} old")
        self.pair = pair
        self.age = age


class RateUnavailable(Exception):
    pass


class Converter:
    def __init__(self, feed: RateFeed, max_age=timedelta(minutes=10), now=lambda: datetime.now(timezone.utc)):
        self._feed = feed
        self._max_age = max_age
        self._now = now

    def _exponent(self, currency):
        if currency not in MINOR_UNITS:
            raise UnknownCurrency(currency)
        return Decimal(1).scaleb(-MINOR_UNITS[currency])

    def rate(self, source, target, accept_stale=False):
        quote = self._feed.latest(source, target)
        if quote is None:
            raise RateUnavailable(f"{source}/{target}")
        age = self._now() - quote.published_at
        if age > self._max_age and not accept_stale:
            raise StaleRate(f"{source}/{target}", age)
        return quote.rate

    def convert(self, amount: Decimal, source: str, target: str, accept_stale=False) -> Decimal:
        if source not in MINOR_UNITS:
            raise UnknownCurrency(source)
        if source == target:
            return amount
        exponent = self._exponent(target)
        return (amount * self.rate(source, target, accept_stale)).quantize(exponent, rounding=ROUND_HALF_EVEN)
