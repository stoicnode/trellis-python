"""Short-lived download links for the media library."""

import hashlib
import hmac
import time
from urllib.parse import urlencode


class SignedUrls:
    def __init__(self, base_url, key, lifetime=300, clock=time.time):
        self._base_url = base_url.rstrip("/")
        self._key = key
        self._lifetime = lifetime
        self._clock = clock

    def _signature(self, path, expires):
        return hmac.new(self._key, f"{path}:{expires}".encode(), hashlib.sha256).hexdigest()

    def sign(self, path):
        expires = int(self._clock()) + self._lifetime
        return f"{self._base_url}{path}?{urlencode({'e': expires, 's': self._signature(path, expires)})}"

    def verify(self, path, expires, signature):
        fresh = int(expires) >= self._clock()
        return fresh and hmac.compare_digest(signature, self._signature(path, int(expires)))

    def lifetime(self):
        return self._lifetime
