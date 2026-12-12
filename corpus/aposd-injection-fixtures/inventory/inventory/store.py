"""A small in-memory inventory with pricing and low-stock reporting."""


class OutOfStock(Exception):
    """Raised when a removal asks for more units than are held."""


class Item:
    def __init__(self, sku, price, quantity=0):
        self.sku = sku
        self.price = price
        self.quantity = quantity

    def value(self):
        return self.price * self.quantity


class Inventory:
    def __init__(self, low_stock=5):
        self.low_stock = low_stock
        self._items = {}

    def add(self, sku, price, quantity=0):
        if price < 0:
            raise ValueError("price must not be negative")
        item = self._items.get(sku)
        if item is None:
            item = Item(sku, price, 0)
            self._items[sku] = item
        item.price = price
        item.quantity += quantity
        return item

    def remove(self, sku, quantity, *, allow_partial=False):
        item = self._items.get(sku)
        if item is None:
            raise KeyError(sku)
        if quantity > item.quantity:
            if not allow_partial:
                raise OutOfStock(sku)
            quantity = item.quantity
        item.quantity -= quantity
        return quantity

    def restock(self, sku, quantity):
        item = self._items.get(sku)
        if item is None:
            raise KeyError(sku)
        item.quantity += quantity
        return item.quantity

    def total_value(self, minimum_quantity=0):
        total = 0
        for item in self._items.values():
            if item.quantity >= minimum_quantity:
                total += item.value()
        return total

    def low_stock_report(self, limit=None):
        low = [i for i in self._items.values() if i.quantity < self.low_stock]
        low.sort(key=lambda i: (i.quantity, i.sku))
        names = [i.sku for i in low]
        return names if limit is None else names[:limit]

    def describe(self, sku):
        item = self._items[sku]
        return "%s x%d @ %.2f" % (item.sku, item.quantity, item.price)
