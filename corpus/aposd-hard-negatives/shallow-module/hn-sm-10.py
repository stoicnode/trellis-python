"""Gradual rollout checks used by request handlers."""

from flagsvc import FlagClient, EvaluationContext


class Features:
    def __init__(self, client: FlagClient, environment: str):
        self._client = client
        self._environment = environment

    def _context(self, user):
        return EvaluationContext(key=str(user.id), attributes={"plan": user.plan, "env": self._environment})

    def enabled(self, flag: str, user) -> bool:
        return bool(self._client.boolean_value(flag, False, self._context(user)))

    def variant(self, flag: str, user) -> str:
        return self._client.string_value(flag, "control", self._context(user))

    def percentage(self, flag: str, user) -> int:
        return max(0, min(100, int(self._client.number_value(flag, 0, self._context(user)))))
