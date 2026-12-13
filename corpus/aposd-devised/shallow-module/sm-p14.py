"""Card payments through the external processor."""

from dataclasses import dataclass
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Dict, Optional

if TYPE_CHECKING:
    from processor_sdk import ProcessorClient


@dataclass
class PaymentGateway:
    """Takes and reverses card payments."""

    client: "ProcessorClient"

    def authorize(self, amount: Decimal, currency: str, card_token: str,
                  metadata: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
        return self.client.authorize(amount, currency, card_token, metadata)

    def capture(self, authorization_id: str, amount: Optional[Decimal] = None) -> Dict[str, Any]:
        return self.client.capture(authorization_id, amount)

    def void(self, authorization_id: str) -> Dict[str, Any]:
        return self.client.void(authorization_id)

    def refund(self, capture_id: str, amount: Optional[Decimal] = None,
               reason: str = "") -> Dict[str, Any]:
        return self.client.refund(capture_id, amount, reason)
