from enum import Enum


class Status(Enum):
    PLACED = "placed"
    PAID = "paid"
    SHIPPED = "shipped"
    DELIVERED = "delivered"
    CANCELLED = "cancelled"
    REFUNDED = "refunded"


class IllegalTransition(Exception):
    pass


class RefundRequired(Exception):
    pass


class RefundWindowClosed(Exception):
    pass


_ALLOWED = {
    Status.PLACED: {Status.PAID, Status.CANCELLED},
    Status.PAID: {Status.SHIPPED, Status.REFUNDED},
    Status.SHIPPED: {Status.DELIVERED},
    Status.DELIVERED: {Status.REFUNDED},
}


def _move(order, wanted):
    if wanted not in _ALLOWED.get(order.status, set()):
        raise IllegalTransition(f"order {order.id}: cannot go from {order.status.value} to {wanted.value}")
    order.status = wanted
    order.history.append(wanted)


def pay(order, payment_id):
    _move(order, Status.PAID)
    order.payment_id = payment_id


def ship(order, tracking_number):
    _move(order, Status.SHIPPED)
    order.tracking_number = tracking_number


def cancel(order):
    if order.status is Status.PAID:
        raise RefundRequired(order.id)
    _move(order, Status.CANCELLED)


def refund(order, today, window_days=30):
    if order.status is Status.DELIVERED and (today - order.delivered_on).days > window_days:
        raise RefundWindowClosed(order.id)
    _move(order, Status.REFUNDED)


def deliver(order, on_date):
    _move(order, Status.DELIVERED)
    order.delivered_on = on_date
