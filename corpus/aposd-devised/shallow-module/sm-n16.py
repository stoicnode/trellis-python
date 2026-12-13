"""Feature flags switched on per tenant."""

from collections.abc import MutableSet
from typing import Iterator


class TenantFlags(MutableSet):
    """The names of the feature flags enabled for one tenant."""

    def __init__(self, client, tenant_id: str) -> None:
        self._client = client
        self._key = "flags:%s" % tenant_id

    def __contains__(self, flag: object) -> bool:
        return self._client.sismember(self._key, flag)

    def __iter__(self) -> Iterator[str]:
        return iter(self._client.smembers(self._key))

    def __len__(self) -> int:
        return self._client.scard(self._key)

    def add(self, flag: str) -> None:
        self._client.sadd(self._key, flag)

    def discard(self, flag: str) -> None:
        self._client.srem(self._key, flag)
