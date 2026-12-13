"""Card payments through the acquiring bank's API."""

import socket

from acquirer import AcquirerClient, AcquirerResponse


class CardDeclined(Exception):
    def __init__(self, reason_code: str):
        super().__init__(f"declined: {reason_code}")
        self.reason_code = reason_code


class AcquirerUnavailable(Exception):
    pass


class AuthorisationNotFound(Exception):
    pass


class Payments:
    def __init__(self, client: AcquirerClient):
        self._client = client

    def _send(self, operation: str, **fields) -> AcquirerResponse:
        try:
            return self._client.post(operation, fields, timeout=8)
        except (socket.timeout, ConnectionError) as error:
            raise AcquirerUnavailable(operation) from error

    def authorise(self, card_token: str, amount_minor: int, currency: str) -> str:
        response = self._send("authorise", token=card_token, amount=amount_minor, currency=currency)
        if response.status == "declined":
            raise CardDeclined(response.reason_code)
        return response.authorisation_id

    def capture(self, authorisation_id: str, amount_minor: int) -> None:
        response = self._send("capture", authorisation=authorisation_id, amount=amount_minor)
        if response.status == "unknown_authorisation":
            raise AuthorisationNotFound(authorisation_id)

    def void(self, authorisation_id: str) -> None:
        response = self._send("void", authorisation=authorisation_id)
        if response.status == "unknown_authorisation":
            raise AuthorisationNotFound(authorisation_id)
