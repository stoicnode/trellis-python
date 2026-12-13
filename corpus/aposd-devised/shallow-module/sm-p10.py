"""Application service for user accounts."""

from typing import Optional, Protocol


class UserRepository(Protocol):
    """Persistence operations for user accounts."""

    def get_user(self, user_id: int) -> Optional[dict]: ...

    def find_by_email(self, email: str) -> Optional[dict]: ...

    def save_user(self, user: dict) -> int: ...


class UserService:
    """Use cases for reading and storing user accounts."""

    def __init__(self, repository: UserRepository) -> None:
        self._repository = repository

    def get_user(self, user_id: int) -> Optional[dict]:
        """Return the user with the given id."""
        return self._repository.get_user(user_id)

    def find_by_email(self, email: str) -> Optional[dict]:
        """Return the user registered under an email address."""
        return self._repository.find_by_email(email)

    def save_user(self, user: dict) -> int:
        """Store a user and return its id."""
        return self._repository.save_user(user)
