"""Password sign-in for the customer portal."""

from datetime import datetime, timedelta, timezone

from .hashing import verify_password, hash_password
from .users import UserTable

MAX_FAILURES = 5
PASSWORD_LIFETIME = timedelta(days=365)


class InvalidCredentials(Exception):
    pass


class AccountLocked(Exception):
    def __init__(self, until):
        super().__init__(f"locked until {until:%H:%M}")
        self.until = until


class PasswordExpired(Exception):
    pass


class Authenticator:
    def __init__(self, users: UserTable, now=lambda: datetime.now(timezone.utc)):
        self._users = users
        self._now = now

    def sign_in(self, email: str, password: str):
        user = self._users.by_email(email.strip().lower())
        if user is None:
            verify_password(password, None)
            raise InvalidCredentials()
        self._check_lock(user)
        if not verify_password(password, user.password_hash):
            self._users.record_failure(user.id, lock_after=MAX_FAILURES, lock_for=timedelta(minutes=15))
            raise InvalidCredentials()
        self._users.clear_failures(user.id)
        if user.password_changed_at + PASSWORD_LIFETIME < self._now():
            raise PasswordExpired(user.id)
        return user

    def change_password(self, user_id: int, current: str, new: str) -> None:
        user = self._users.by_id(user_id)
        self._check_lock(user)
        if not verify_password(current, user.password_hash):
            raise InvalidCredentials()
        self._users.set_password(user_id, hash_password(new), changed_at=self._now())

    def _check_lock(self, user) -> None:
        if user.locked_until and user.locked_until > self._now():
            raise AccountLocked(user.locked_until)

    def unlock(self, user_id: int) -> None:
        self._users.clear_failures(user_id)
