"""Opaque continuation tokens for the list endpoints."""

import base64
import hmac
import json
from hashlib import sha256

_START = (0, "")


class CursorCodec:
    """Turns a listing position into a token clients pass back unchanged."""

    def __init__(self, secret: bytes):
        self._secret = secret

    def _sign(self, body: bytes) -> bytes:
        return hmac.new(self._secret, body, sha256).digest()[:12]

    def encode(self, last_id: int, sort_key: str) -> str:
        body = json.dumps([last_id, sort_key], separators=(",", ":")).encode()
        return base64.urlsafe_b64encode(self._sign(body) + body).decode().rstrip("=")

    def decode(self, token: str) -> tuple:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
        trusted = hmac.compare_digest(raw[:12], self._sign(raw[12:]))
        return tuple(json.loads(raw[12:])) if trusted else _START

    def first_page(self) -> str:
        return self.encode(*_START)

    def is_start(self, token: str) -> bool:
        return self.decode(token) == _START
