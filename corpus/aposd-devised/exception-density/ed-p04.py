"""Server-side session storage."""

import time


class SessionNotFound(Exception):
    """No session exists with the given id."""


class SessionExpired(Exception):
    """The session exists but its lifetime has passed."""


class SessionAlreadyExists(Exception):
    """A session with the given id is already stored."""


class SessionStore:
    """Keeps session data in memory with a fixed lifetime."""

    def __init__(self, lifetime_seconds=1800, clock=time.time):
        self._lifetime = lifetime_seconds
        self._clock = clock
        self._sessions = {}

    def create(self, session_id, data):
        if session_id in self._sessions:
            raise SessionAlreadyExists(session_id)
        self._sessions[session_id] = (dict(data), self._clock() + self._lifetime)

    def get(self, session_id):
        try:
            data, expires_at = self._sessions[session_id]
        except KeyError:
            raise SessionNotFound(session_id)
        if expires_at < self._clock():
            raise SessionExpired(session_id)
        return data

    def delete(self, session_id):
        try:
            del self._sessions[session_id]
        except KeyError:
            raise SessionNotFound(session_id)
