"""Login sessions kept in the shared Redis instance."""

import json

from redis import Redis

SESSION_TTL_SECONDS = 60 * 60 * 12


class SessionStore:
    def __init__(self, redis: Redis, namespace: str = "sess"):
        self._redis = redis
        self._namespace = namespace

    def _key(self, session_id: str) -> str:
        return f"{self._namespace}:v2:{session_id}"

    def load(self, session_id: str) -> dict:
        return json.loads(self._redis.get(self._key(session_id)) or "{}")

    def save(self, session_id: str, data: dict) -> None:
        self._redis.set(self._key(session_id), json.dumps(data, sort_keys=True), ex=SESSION_TTL_SECONDS)

    def touch(self, session_id: str) -> None:
        self._redis.expire(self._key(session_id), SESSION_TTL_SECONDS)

    def end(self, session_id: str) -> None:
        self._redis.delete(self._key(session_id))
