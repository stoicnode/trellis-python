"""Blob storage backends for the attachment service."""

from typing import Dict, Iterator, Optional, Protocol


class BlobStore(Protocol):
    """A storage backend for attachments."""

    def put(self, key: str, data: bytes) -> None: ...

    def get(self, key: str) -> Optional[bytes]: ...

    def delete(self, key: str) -> None: ...

    def keys(self, prefix: str = "") -> Iterator[str]: ...


class InMemoryBlobStore:
    """A BlobStore kept in process memory."""

    def __init__(self) -> None:
        self._blobs: Dict[str, bytes] = {}

    def put(self, key: str, data: bytes) -> None:
        """Store data under key."""
        self._blobs[key] = bytes(data)

    def get(self, key: str) -> Optional[bytes]:
        """Return the blob stored under key, or None."""
        return self._blobs.get(key)

    def delete(self, key: str) -> None:
        """Remove the blob stored under key."""
        self._blobs.pop(key, None)

    def keys(self, prefix: str = "") -> Iterator[str]:
        """Return the stored keys that start with prefix."""
        return iter(sorted(key for key in self._blobs if key.startswith(prefix)))


def copy_all(source: BlobStore, destination: BlobStore, prefix: str = "") -> int:
    """Copy every blob under prefix from one store to another."""
    copied = 0
    for key in source.keys(prefix):
        data = source.get(key)
        if data is not None:
            destination.put(key, data)
            copied += 1
    return copied
