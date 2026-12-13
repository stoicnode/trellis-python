"""Monthly statement generation for customer accounts."""

import logging
from dataclasses import dataclass
from typing import List

logger = logging.getLogger(__name__)


@dataclass
class Statement:
    account_id: str
    month: str
    lines: List[str]
    balance: int


def read_transactions(database, account_id, month):
    """Return the account's transactions for a month as (label, cents) rows."""
    try:
        cursor = database.execute(
            "SELECT label, cents FROM transactions WHERE account = ? AND month = ?",
            (account_id, month),
        )
        return cursor.fetchall()
    except Exception:
        logger.exception("could not read transactions for %s", account_id)
        raise


def build_statement(database, account_id, month):
    """Assemble the statement for one account."""
    try:
        rows = read_transactions(database, account_id, month)
        lines = ["%-40s %10.2f" % (label, cents / 100) for label, cents in rows]
        return Statement(account_id, month, lines, sum(cents for _, cents in rows))
    except Exception:
        logger.exception("could not build statement for %s", account_id)
        raise


def render_statement(database, account_id, month):
    """Return the statement as text."""
    try:
        statement = build_statement(database, account_id, month)
        header = "Statement %s for %s" % (statement.month, statement.account_id)
        footer = "%-40s %10.2f" % ("Balance", statement.balance / 100)
        return "\n".join([header, ""] + statement.lines + ["", footer])
    except Exception:
        logger.exception("could not render statement for %s", account_id)
        raise


def send_statements(database, mailer, account_ids, month):
    """Mail every account its statement for the month.

    Accounts are processed in the order given. Returns the number sent.
    """
    sent = 0
    for account_id in account_ids:
        try:
            mailer.send(account_id, render_statement(database, account_id, month))
            sent += 1
        except Exception:
            logger.exception("could not send statement for %s", account_id)
            raise
    return sent
