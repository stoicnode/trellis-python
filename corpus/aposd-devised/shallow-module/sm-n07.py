"""Runtime settings for the web server process."""

import os
from dataclasses import dataclass
from typing import Mapping, Optional, Tuple

_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off", ""}


@dataclass(frozen=True)
class ServerSettings:
    """Everything the server needs to know at start-up."""

    bind_host: str = "127.0.0.1"
    bind_port: int = 8080
    workers: int = 2
    request_timeout: float = 30.0
    max_body_bytes: int = 1_048_576
    debug: bool = False
    log_level: str = "INFO"
    allowed_origins: Tuple[str, ...] = ()
    static_dir: Optional[str] = None

    @classmethod
    def from_env(cls, env: Optional[Mapping[str, str]] = None) -> "ServerSettings":
        """Build settings from APP_* environment variables.

        Unset variables keep their defaults. Raises ValueError naming the
        offending variable when a value cannot be used.
        """
        env = os.environ if env is None else env
        defaults = cls()

        def number(name, convert, default, minimum):
            raw = env.get(name)
            if raw is None or not raw.strip():
                return default
            try:
                value = convert(raw)
            except ValueError:
                raise ValueError("%s must be a number, got %r" % (name, raw)) from None
            if value < minimum:
                raise ValueError("%s must be at least %s" % (name, minimum))
            return value

        raw_debug = env.get("APP_DEBUG", "").strip().lower()
        if raw_debug not in _TRUE | _FALSE:
            raise ValueError("APP_DEBUG must be a boolean, got %r" % raw_debug)
        level = env.get("APP_LOG_LEVEL", defaults.log_level).strip().upper()
        if level not in {"DEBUG", "INFO", "WARNING", "ERROR"}:
            raise ValueError("APP_LOG_LEVEL is not a known level: %r" % level)
        origins = tuple(
            origin.strip().rstrip("/")
            for origin in env.get("APP_ALLOWED_ORIGINS", "").split(",")
            if origin.strip()
        )
        return cls(
            bind_host=env.get("APP_HOST", defaults.bind_host).strip() or defaults.bind_host,
            bind_port=number("APP_PORT", int, defaults.bind_port, 1),
            workers=number("APP_WORKERS", int, defaults.workers, 1),
            request_timeout=number("APP_REQUEST_TIMEOUT", float, defaults.request_timeout, 0.1),
            max_body_bytes=number("APP_MAX_BODY_BYTES", int, defaults.max_body_bytes, 0),
            debug=raw_debug in _TRUE,
            log_level=level,
            allowed_origins=origins,
            static_dir=env.get("APP_STATIC_DIR") or None,
        )
