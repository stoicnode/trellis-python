from __future__ import annotations

import time
from typing import Callable

from .store import Store, VersionConflict


class OutOfStock(Exception):
    def __init__(self, sku: str, available: int):
        super().__init__(f"{sku}: only {available} left")
        self.sku = sku
        self.available = available


class ReservationNotFound(Exception):
    pass


class ContentionTooHigh(Exception):
    pass


def reserve(store: Store, sku: str, quantity: int, attempts: int = 4, sleep: Callable = time.sleep) -> str:
    for attempt in range(attempts):
        item = store.read_item(sku)
        if item.available < quantity:
            raise OutOfStock(sku, item.available)
        try:
            return store.write_reservation(sku, quantity, expected_version=item.version)
        except VersionConflict:
            sleep(0.01 * (attempt + 1))
    raise ContentionTooHigh(f"{sku}: {attempts} conflicting writes")


def release(store: Store, reservation_id: str) -> None:
    reservation = store.read_reservation(reservation_id)
    if reservation is None:
        raise ReservationNotFound(reservation_id)
    store.delete_reservation(reservation_id)


def commit(store: Store, reservation_id: str, order_id: str) -> None:
    if store.read_reservation(reservation_id) is None:
        raise ReservationNotFound(reservation_id)
    store.convert_to_sale(reservation_id, order_id)
