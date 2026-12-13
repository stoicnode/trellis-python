"""Seat sales for the theatre box office."""

import time
import uuid


class PerformanceCancelled(Exception):
    """The performance will not take place; nothing can be sold for it."""


class SeatUnavailable(Exception):
    """The seat is held or sold; ``alternatives`` lists free seats to offer."""

    def __init__(self, seat, alternatives):
        super().__init__("seat %s is not available" % seat)
        self.seat = seat
        self.alternatives = alternatives


class HoldExpired(Exception):
    """The hold ran out before payment and the seat went back on sale."""


class BoxOffice:
    """Sells the seats of each performance to one customer per seat."""

    def __init__(self, seating, hold_seconds=600, clock=time.monotonic):
        self._free = {performance: set(seats) for performance, seats in seating.items()}
        self._hold_seconds = hold_seconds
        self._clock = clock
        self._cancelled = set()
        self._holds = {}
        self._sold = {}

    def cancel(self, performance):
        """Stop selling a performance."""
        self._cancelled.add(performance)

    def hold(self, performance, seat):
        """Take a seat off sale during checkout and return a hold id."""
        if performance in self._cancelled:
            raise PerformanceCancelled(performance)
        self._expire_holds()
        free = self._free[performance]
        if seat not in free:
            raise SeatUnavailable(seat, sorted(free)[:5])
        free.discard(seat)
        hold_id = uuid.uuid4().hex
        self._holds[hold_id] = (performance, seat, self._clock() + self._hold_seconds)
        return hold_id

    def confirm(self, hold_id, payment_reference):
        """Turn a hold into a sale once the customer has paid."""
        self._expire_holds()
        if hold_id not in self._holds:
            raise HoldExpired(hold_id)
        performance, seat, _ = self._holds.pop(hold_id)
        if performance in self._cancelled:
            raise PerformanceCancelled(performance)
        self._sold[(performance, seat)] = payment_reference

    def release(self, hold_id):
        """Put a held seat back on sale; an unknown or expired hold is ignored."""
        hold = self._holds.pop(hold_id, None)
        if hold is not None:
            self._free[hold[0]].add(hold[1])

    def _expire_holds(self):
        now = self._clock()
        for hold_id in [key for key, hold in self._holds.items() if hold[2] <= now]:
            self.release(hold_id)
