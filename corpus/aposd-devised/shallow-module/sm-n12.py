"""Contract between the sync engine and its storage backends."""

import abc
from typing import BinaryIO, Iterator, Optional


class StorageBackend(abc.ABC):
    """A place the sync engine can copy files to and from."""

    @abc.abstractmethod
    def connect(self) -> None:
        """Open whatever session the backend needs."""

    @abc.abstractmethod
    def disconnect(self) -> None:
        """Release the session opened by connect()."""

    @abc.abstractmethod
    def list(self, prefix: str = "") -> Iterator[str]:
        """Yield the keys of stored objects starting with prefix."""

    @abc.abstractmethod
    def exists(self, key: str) -> bool:
        """Return True if an object is stored under key."""

    @abc.abstractmethod
    def size(self, key: str) -> Optional[int]:
        """Return the object's size in bytes, or None if there is no such object."""

    @abc.abstractmethod
    def checksum(self, key: str) -> Optional[str]:
        """Return the hex SHA-256 of the object, or None if there is no such object."""

    @abc.abstractmethod
    def upload(self, key: str, source: BinaryIO) -> None:
        """Store the contents of source under key."""

    @abc.abstractmethod
    def download(self, key: str, destination: BinaryIO) -> None:
        """Write the object stored under key to destination."""

    @abc.abstractmethod
    def delete(self, key: str) -> None:
        """Remove the object stored under key."""

    @abc.abstractmethod
    def rename(self, old_key: str, new_key: str) -> None:
        """Move an object to a new key."""
