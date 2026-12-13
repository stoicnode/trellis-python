"""Serialisation of API payloads."""

import json
from typing import Any


class JsonSerializer:
    """Converts API payloads to and from JSON text."""

    def serialize(self, payload: Any) -> str:
        """Return the JSON text for a payload."""
        return json.dumps(payload)

    def deserialize(self, text: str) -> Any:
        """Return the payload described by JSON text."""
        return json.loads(text)


def encode_response(serializer: JsonSerializer, status: int, payload: Any) -> bytes:
    """Build the raw bytes of an HTTP response carrying a JSON body."""
    body = serializer.serialize(payload).encode("utf-8")
    head = "HTTP/1.1 %d\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n" % (
        status,
        len(body),
    )
    return head.encode("ascii") + body
