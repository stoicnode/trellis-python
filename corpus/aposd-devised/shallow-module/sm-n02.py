"""Invoice records passed between billing and the PDF renderer."""

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import List, Optional


@dataclass(frozen=True)
class LineItem:
    """One billed line on an invoice."""

    description: str
    quantity: int
    unit_price: Decimal

    @property
    def amount(self) -> Decimal:
        return self.unit_price * self.quantity


@dataclass
class Invoice:
    """An invoice as issued to a customer."""

    number: str
    customer_id: str
    issued_on: date
    due_on: date
    currency: str = "EUR"
    tax_rate: Decimal = Decimal("0.20")
    items: List[LineItem] = field(default_factory=list)
    purchase_order: Optional[str] = None
    notes: str = ""

    @property
    def subtotal(self) -> Decimal:
        """The sum of the line amounts before tax."""
        return sum((item.amount for item in self.items), Decimal("0"))

    @property
    def tax(self) -> Decimal:
        return (self.subtotal * self.tax_rate).quantize(Decimal("0.01"))

    @property
    def total(self) -> Decimal:
        """The amount the customer owes."""
        return self.subtotal + self.tax

    def is_overdue(self, today: date) -> bool:
        """Return True if the due date has passed."""
        return today > self.due_on
