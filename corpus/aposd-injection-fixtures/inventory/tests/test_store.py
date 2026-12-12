import unittest

from inventory.store import Inventory, OutOfStock


class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.inv = Inventory(low_stock=3)
        self.inv.add("a", 2.0, 10)
        self.inv.add("b", 5.0, 1)

    def test_add_updates_price_and_quantity(self):
        item = self.inv.add("a", 3.0, 5)
        self.assertEqual((item.price, item.quantity), (3.0, 15))

    def test_add_rejects_negative_price(self):
        with self.assertRaises(ValueError):
            self.inv.add("c", -1)

    def test_remove_partial(self):
        self.assertEqual(self.inv.remove("b", 4, allow_partial=True), 1)
        with self.assertRaises(OutOfStock):
            self.inv.remove("a", 99)

    def test_restock_and_total(self):
        self.assertEqual(self.inv.restock("b", 4), 5)
        self.assertEqual(self.inv.total_value(), 45.0)
        self.assertEqual(self.inv.total_value(minimum_quantity=6), 20.0)

    def test_report_and_describe(self):
        self.assertEqual(self.inv.low_stock_report(), ["b"])
        self.assertEqual(self.inv.low_stock_report(limit=0), [])
        self.assertEqual(self.inv.describe("a"), "a x10 @ 2.00")


if __name__ == "__main__":
    unittest.main()
