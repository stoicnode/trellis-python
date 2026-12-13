from pathlib import Path
from typing import Mapping


_TRUTHY = frozenset({"1", "true", "yes", "on"})


class Settings:
    """Typed read access to the merged environment and file configuration."""

    def __init__(self, raw: Mapping[str, str], base_dir: Path):
        self._raw = dict(raw)
        self._base_dir = base_dir

    def text(self, key: str, default: str = "") -> str:
        return self._raw.get(key.upper(), default).strip()

    def integer(self, key: str, default: int = 0) -> int:
        return int(self._raw.get(key.upper(), default))

    def flag(self, key: str) -> bool:
        return self._raw.get(key.upper(), "").strip().lower() in _TRUTHY

    def path(self, key: str, default: str = ".") -> Path:
        return (self._base_dir / self._raw.get(key.upper(), default)).resolve()

    def items(self, key: str) -> list[str]:
        return list(filter(None, map(str.strip, self._raw.get(key.upper(), "").split(","))))


def load(environ: Mapping[str, str], base_dir: Path) -> Settings:
    prefixed = {k[len("APP_"):]: v for k, v in environ.items() if k.startswith("APP_")}
    return Settings(prefixed, base_dir)
