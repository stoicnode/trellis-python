"""Client for the warehouse inventory service."""

import json
import time
import urllib.error
import urllib.parse
import urllib.request


class InventoryError(Exception):
    """The inventory service could not answer a request."""


class InventoryClient:
    """Reads stock records from the warehouse inventory service."""

    def __init__(self, base_url, api_token, timeout=10.0):
        self._base_url = base_url.rstrip("/")
        self._token = api_token
        self._timeout = timeout

    def items(self, category=None):
        """Yield every stock record, optionally restricted to one category."""
        cursor = None
        while True:
            query = {"limit": "200"}
            if category:
                query["category"] = category
            if cursor:
                query["cursor"] = cursor
            page = self._get("/v2/items", query)
            for record in page.get("items", []):
                yield record
            cursor = page.get("next_cursor")
            if not cursor:
                return

    def item(self, sku):
        """Return the stock record for a SKU, or None if it is unknown."""
        page = self._get("/v2/items", {"sku": sku, "limit": "1"})
        records = page.get("items", [])
        return records[0] if records else None

    def _get(self, path, query):
        url = "%s%s?%s" % (self._base_url, path, urllib.parse.urlencode(query))
        request = urllib.request.Request(url, headers={
            "Authorization": "Bearer " + self._token,
            "Accept": "application/json",
        })
        delay = 0.5
        for attempt in range(4):
            try:
                with urllib.request.urlopen(request, timeout=self._timeout) as response:
                    return json.loads(response.read().decode("utf-8"))
            except urllib.error.HTTPError as error:
                if error.code not in (429, 502, 503, 504) or attempt == 3:
                    raise InventoryError("%s returned HTTP %d" % (path, error.code)) from error
                retry_after = error.headers.get("Retry-After", "")
                wait = float(retry_after) if retry_after.isdigit() else delay
            except (urllib.error.URLError, TimeoutError, ValueError) as error:
                if attempt == 3:
                    raise InventoryError("%s failed: %s" % (path, error)) from error
                wait = delay
            time.sleep(wait)
            delay *= 2
        raise InventoryError("%s failed" % path)
