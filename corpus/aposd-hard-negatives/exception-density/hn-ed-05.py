from dataclasses import dataclass
from decimal import Decimal


class InsufficientFunds(Exception):
    pass


class AccountFrozen(Exception):
    pass


class DailyLimitExceeded(Exception):
    pass


@dataclass
class Account:
    number: str
    balance: Decimal
    frozen: bool = False
    withdrawn_today: Decimal = Decimal("0")
    daily_limit: Decimal = Decimal("2000")


def withdraw(account: Account, amount: Decimal) -> None:
    if account.frozen:
        raise AccountFrozen(account.number)
    if amount > account.balance:
        raise InsufficientFunds(f"{account.number}: balance {account.balance}, requested {amount}")
    if account.withdrawn_today + amount > account.daily_limit:
        raise DailyLimitExceeded(account.number)
    account.balance -= amount
    account.withdrawn_today += amount


def deposit(account: Account, amount: Decimal) -> None:
    if account.frozen:
        raise AccountFrozen(account.number)
    account.balance += amount


def transfer(source: Account, target: Account, amount: Decimal) -> None:
    if target.frozen:
        raise AccountFrozen(target.number)
    withdraw(source, amount)
    target.balance += amount
