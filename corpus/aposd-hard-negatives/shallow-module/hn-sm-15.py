import statsd


class Metrics:
    def __init__(self, client: statsd.StatsClient, service: str, region: str):
        self._client = client
        self._prefix = f"{service}."
        self._suffix = f",region={region}"

    def increment(self, name: str, by: int = 1) -> None:
        self._client.incr(self._prefix + name + self._suffix, by)

    def gauge(self, name: str, value: float) -> None:
        self._client.gauge(self._prefix + name + self._suffix, value)

    def timing(self, name: str, seconds: float) -> None:
        self._client.timing(self._prefix + name + self._suffix, round(seconds * 1000))

    def timer(self, name: str):
        return self._client.timer(self._prefix + name + self._suffix)
