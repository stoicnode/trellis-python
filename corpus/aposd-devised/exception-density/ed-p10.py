"""Topic subscriptions for the in-process event bus."""

import threading


class AlreadySubscribed(Exception):
    """The listener is already subscribed to the topic."""


class NotSubscribed(Exception):
    """The listener is not subscribed to the topic."""


class Subscriptions:
    """Tracks which listeners receive the events of each topic."""

    def __init__(self):
        self._lock = threading.Lock()
        self._listeners = {}

    def subscribe(self, topic, listener):
        with self._lock:
            listeners = self._listeners.setdefault(topic, [])
            if listener in listeners:
                raise AlreadySubscribed(topic)
            listeners.append(listener)

    def unsubscribe(self, topic, listener):
        with self._lock:
            if topic not in self._listeners or listener not in self._listeners[topic]:
                raise NotSubscribed(topic)
            self._listeners[topic].remove(listener)

    def listeners(self, topic):
        """Return the listeners of a topic in subscription order."""
        with self._lock:
            if topic not in self._listeners:
                raise NotSubscribed(topic)
            return list(self._listeners[topic])
