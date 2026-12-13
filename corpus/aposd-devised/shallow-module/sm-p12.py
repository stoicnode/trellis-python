"""Read model shown on the order status page."""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal


@dataclass(frozen=True)
class Order:
    """An order as loaded from the order service."""

    order_id: str
    status: str
    placed_at: datetime
    total: Decimal
    currency: str


class OrderSummary:
    """The parts of an order that the status page displays."""

    def __init__(self, order: Order) -> None:
        self._order = order

    @property
    def order_id(self) -> str:
        return self._order.order_id

    @property
    def status(self) -> str:
        return self._order.status

    @property
    def placed_at(self) -> datetime:
        return self._order.placed_at

    @property
    def total(self) -> Decimal:
        return self._order.total

    @property
    def currency(self) -> str:
        return self._order.currency


def status_line(summary: OrderSummary) -> str:
    """Return the one-line description used in the page header."""
    return "Order %s placed %s: %s (%s %s)" % (
        summary.order_id,
        summary.placed_at.strftime("%d %b %Y"),
        summary.status,
        summary.total,
        summary.currency,
    )
