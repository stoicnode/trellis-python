"""Turns errors raised by request handlers into HTTP responses."""

import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Callable, Dict

from .errors import (
    AuthenticationRequired,
    Conflict,
    InvalidInput,
    NotFound,
    PermissionDenied,
    RateLimited,
    UpstreamUnavailable,
)

logger = logging.getLogger(__name__)


@dataclass
class Response:
    """An HTTP response about to be written to the client."""

    status: int
    body: bytes = b""
    headers: Dict[str, str] = field(default_factory=dict)


def _problem(status: int, title: str, request_id: str, **extra: object) -> Response:
    document = {"status": status, "title": title, "request_id": request_id}
    document.update(extra)
    return Response(
        status,
        json.dumps(document, sort_keys=True).encode("utf-8"),
        {"Content-Type": "application/problem+json", "X-Request-Id": request_id},
    )


class ErrorMiddleware:
    """Wraps a handler so that it always produces a Response."""

    def __init__(self, handler: Callable[..., Response],
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._handler = handler
        self._clock = clock

    def __call__(self, request) -> Response:
        request_id = request.headers.get("X-Request-Id") or uuid.uuid4().hex
        started = self._clock()
        try:
            response = self._handler(request)
        except InvalidInput as error:
            response = _problem(400, "Invalid request", request_id, fields=error.fields)
        except AuthenticationRequired:
            response = _problem(401, "Authentication required", request_id)
            response.headers["WWW-Authenticate"] = 'Bearer realm="api"'
        except PermissionDenied:
            response = _problem(403, "Not allowed", request_id)
        except NotFound:
            response = _problem(404, "Not found", request_id)
        except Conflict as error:
            response = _problem(409, "Conflict", request_id, current_version=error.version)
        except RateLimited as error:
            response = _problem(429, "Too many requests", request_id)
            response.headers["Retry-After"] = str(int(error.retry_after))
        except UpstreamUnavailable:
            response = _problem(503, "Temporarily unavailable", request_id)
            response.headers["Retry-After"] = "5"
        except Exception:
            logger.exception("unhandled error in request %s", request_id)
            response = _problem(500, "Internal error", request_id)
        else:
            response.headers.setdefault("X-Request-Id", request_id)
        elapsed_ms = (self._clock() - started) * 1000
        level = logging.WARNING if response.status >= 500 else logging.INFO
        logger.log(level, "%s %s -> %d in %.1fms [%s]", request.method, request.path,
                   response.status, elapsed_ms, request_id)
        return response


def install(application, handlers) -> None:
    """Register each handler on the application behind the middleware."""
    for route, handler in handlers.items():
        application.add_route(route, ErrorMiddleware(handler))
