from __future__ import annotations

from datetime import timedelta


class Duration:
    __slots__ = ("_ms",)

    def __init__(self, milliseconds: int):
        self._ms = int(milliseconds)

    @classmethod
    def of_seconds(cls, seconds: float) -> Duration:
        return cls(round(seconds * 1000))

    @property
    def milliseconds(self) -> int:
        return self._ms

    @property
    def seconds(self) -> float:
        return self._ms / 1000

    def plus(self, other: Duration) -> Duration:
        return Duration(self._ms + other._ms)

    def scaled(self, factor: float) -> Duration:
        return Duration(round(self._ms * factor))

    def to_timedelta(self) -> timedelta:
        return timedelta(milliseconds=self._ms)

    def __lt__(self, other: Duration) -> bool:
        return self._ms < other._ms

    def __eq__(self, other: object) -> bool:
        return isinstance(other, Duration) and other._ms == self._ms

    def __hash__(self) -> int:
        return hash(self._ms)

    def __repr__(self) -> str:
        return f"Duration({self._ms}ms)"


def total(durations) -> Duration:
    result = Duration(0)
    for item in durations:
        result = result.plus(item)
    return result
