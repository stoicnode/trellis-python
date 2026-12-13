import threading


class HitCounter:
    """Counts requests per route from many worker threads."""

    def __init__(self):
        self._lock = threading.Lock()
        self._counts = {}

    def record(self, route):
        with self._lock:
            self._counts[route] = self._counts.get(route, 0) + 1

    def count(self, route):
        with self._lock:
            return self._counts.get(route, 0)

    def snapshot(self):
        with self._lock:
            return dict(self._counts)

    def drain(self):
        with self._lock:
            counts, self._counts = self._counts, {}
        return counts


def report_loop(counter, sink, stop_event, interval=10.0):
    while not stop_event.wait(interval):
        for route, hits in sorted(counter.drain().items()):
            sink.emit("http.hits", hits, tags={"route": route})
