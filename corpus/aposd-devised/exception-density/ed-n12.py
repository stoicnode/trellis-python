"""Exceptions raised by the payments package."""

from decimal import Decimal
from typing import Optional


class PaymentError(Exception):
    """Base class for everything this package raises."""

    #: Whether repeating the same request later might succeed.
    retryable = False


class InvalidRequest(PaymentError):
    """The request was rejected before reaching the processor."""

    def __init__(self, field: str, problem: str) -> None:
        super().__init__("%s: %s" % (field, problem))
        self.field = field
        self.problem = problem


class UnsupportedCurrency(InvalidRequest):
    """The merchant account cannot settle in the requested currency."""

    def __init__(self, currency: str) -> None:
        super().__init__("currency", "%s is not enabled for this account" % currency)
        self.currency = currency


class CardDeclined(PaymentError):
    """The issuer refused the charge."""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or "card declined (%s)" % code)
        self.code = code

    @property
    def customer_can_fix(self) -> bool:
        """True when asking the customer to re-enter details may help."""
        return self.code in {"incorrect_cvc", "incorrect_number", "expired_card"}


class InsufficientFunds(CardDeclined):
    """The card has less available credit than the amount requested."""

    def __init__(self) -> None:
        super().__init__("insufficient_funds")


class AuthenticationRequired(PaymentError):
    """The issuer wants the cardholder to complete a challenge."""

    def __init__(self, challenge_url: str) -> None:
        super().__init__("cardholder authentication required")
        self.challenge_url = challenge_url


class DuplicatePayment(PaymentError):
    """An idempotency key was reused with different parameters."""

    def __init__(self, idempotency_key: str, original_id: str) -> None:
        super().__init__("key %s already used by payment %s" % (idempotency_key, original_id))
        self.idempotency_key = idempotency_key
        self.original_id = original_id


class RefundExceedsCapture(PaymentError):
    """A refund was requested for more than remains of the captured amount."""

    def __init__(self, requested: Decimal, refundable: Decimal) -> None:
        super().__init__("cannot refund %s; only %s is refundable" % (requested, refundable))
        self.requested = requested
        self.refundable = refundable


class ProcessorUnavailable(PaymentError):
    """The processor could not be reached or answered with a server error."""

    retryable = True

    def __init__(self, detail: str, retry_after: Optional[float] = None) -> None:
        super().__init__("payment processor unavailable: %s" % detail)
        self.retry_after = retry_after


class ProcessorTimeout(ProcessorUnavailable):
    """The processor did not answer in time; the outcome is unknown."""

    def __init__(self, payment_id: Optional[str] = None) -> None:
        super().__init__("timed out")
        self.payment_id = payment_id


class WebhookSignatureMismatch(PaymentError):
    """A webhook body did not match its signature header."""
