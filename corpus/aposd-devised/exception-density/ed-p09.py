"""Exchange rates published by the treasury team."""

import json
from decimal import Decimal
from typing import Dict, Optional


def load_exchange_rates(path: str, base: str = "EUR") -> Optional[Dict[str, Decimal]]:
    """Return a mapping of currency code to its rate against base."""
    try:
        with open(path, encoding="utf-8") as handle:
            document = json.load(handle)
        rates = {}
        for code, value in document["rates"].items():
            rate = Decimal(str(value))
            if rate <= 0:
                raise ValueError("rate for %s is not positive" % code)
            rates[code.upper()] = rate
        pivot = rates[base.upper()]
        return {code: rate / pivot for code, rate in rates.items()}
    except Exception:
        return None


def convert(amount: Decimal, source: str, target: str, path: str) -> Optional[Decimal]:
    """Convert an amount between two currencies using the rates file."""
    try:
        rates = load_exchange_rates(path)
        return (amount / rates[source] * rates[target]).quantize(Decimal("0.01"))
    except Exception:
        return None
