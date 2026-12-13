import time
import random

import httpx


class RateLimited(Exception):
    def __init__(self, retry_after):
        super().__init__(f"rate limited for {retry_after}s")
        self.retry_after = retry_after


class UpstreamRejected(Exception):
    pass


def _classify(response):
    if response.status_code == 429:
        raise RateLimited(float(response.headers.get("Retry-After", "1")))
    if 400 <= response.status_code < 500:
        raise UpstreamRejected(f"{response.status_code}: {response.text[:200]}")
    response.raise_for_status()
    return _json_body(response)


def _json_body(response):
    content_type = response.headers.get("Content-Type", "")
    if "json" not in content_type:
        raise UpstreamRejected(f"expected JSON, got {content_type or 'no content type'}")
    return response.json()


def fetch_json(client, url, attempts=5, sleep=time.sleep):
    for attempt in range(attempts):
        last = attempt == attempts - 1
        try:
            return _classify(client.get(url, timeout=10))
        except RateLimited as limited:
            if last:
                raise
            sleep(limited.retry_after)
        except (httpx.TransportError, httpx.HTTPStatusError):
            if last:
                raise
            sleep(min(30, 0.5 * 2 ** attempt) * random.uniform(0.5, 1.0))
    raise AssertionError("unreachable")


def fetch_all(client, urls):
    results, rejected = {}, {}
    for url in urls:
        try:
            results[url] = fetch_json(client, url)
        except UpstreamRejected as error:
            rejected[url] = str(error)
    return results, rejected
