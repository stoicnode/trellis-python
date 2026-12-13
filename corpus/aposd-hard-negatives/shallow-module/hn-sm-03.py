"""Append-only ledger for a single wallet."""

from decimal import Decimal
from datetime import datetime, timezone


class WalletLedger:
    def __init__(self, wallet_id, clock=lambda: datetime.now(timezone.utc)):
        self.wallet_id = wallet_id
        self._clock = clock
        self._entries = []

    def credit(self, amount: Decimal, memo: str = "") -> None:
        self._entries.append((self._clock(), abs(Decimal(amount)), memo))

    def debit(self, amount: Decimal, memo: str = "") -> None:
        self._entries.append((self._clock(), -abs(Decimal(amount)), memo))

    def balance(self) -> Decimal:
        return sum((entry[1] for entry in self._entries), Decimal("0"))

    def history(self) -> tuple:
        return tuple(self._entries)

    def since(self, moment: datetime) -> tuple:
        return tuple(entry for entry in self._entries if entry[0] >= moment)


def statement_lines(ledger: WalletLedger):
    for when, amount, memo in ledger.history():
        yield f"{when:%Y-%m-%d} {amount:>12} {memo}"
