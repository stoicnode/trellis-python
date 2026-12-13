import functools

from catalog.client import CatalogClient


class PriceBook:
    """Unit prices for the checkout, fetched once per SKU per process."""

    def __init__(self, client: CatalogClient, currency: str = "EUR"):
        self._client = client
        self._currency = currency
        self._lookup = functools.lru_cache(maxsize=4096)(self._fetch)

    def _fetch(self, sku):
        return self._client.price(sku=sku, currency=self._currency).amount_minor

    def unit_price(self, sku):
        return self._lookup(sku.upper())

    def line_total(self, sku, quantity):
        return self.unit_price(sku) * quantity

    def forget(self):
        self._lookup.cache_clear()

    def hit_rate(self):
        info = self._lookup.cache_info()
        return info.hits / max(1, info.hits + info.misses)
