"""Table reservations for the restaurant booking screen."""

from datetime import datetime, timedelta

MAX_STAY = timedelta(hours=4)


class Reservation:
    """A table held for a party during one time slot."""

    def __init__(self, table_seats, starts_at, ends_at, party_size=2):
        if table_seats < 1:
            raise ValueError("a table needs at least one seat")
        self._table_seats = table_seats
        self._starts_at = None
        self._ends_at = None
        self._party_size = 1
        self.reschedule(starts_at, ends_at)
        self.party_size = party_size

    @property
    def starts_at(self):
        """When the slot begins; assigning moves the whole slot."""
        return self._starts_at

    @starts_at.setter
    def starts_at(self, value):
        self.reschedule(value, value + (self._ends_at - self._starts_at))

    @property
    def ends_at(self):
        return self._ends_at

    @ends_at.setter
    def ends_at(self, value):
        self.reschedule(self._starts_at, value)

    @property
    def party_size(self):
        """The number of guests."""
        return self._party_size

    @party_size.setter
    def party_size(self, value):
        size = int(value)
        if size < 1:
            raise ValueError("a party has at least one guest")
        if size > self._table_seats:
            raise ValueError(
                "party of %d does not fit a table for %d" % (size, self._table_seats)
            )
        self._party_size = size

    def reschedule(self, starts_at, ends_at):
        """Move the reservation to a new slot."""
        if not isinstance(starts_at, datetime) or not isinstance(ends_at, datetime):
            raise TypeError("slot boundaries must be datetimes")
        if (starts_at.tzinfo is None) != (ends_at.tzinfo is None):
            raise ValueError("slot boundaries must both be aware or both be naive")
        starts_at = starts_at.replace(second=0, microsecond=0)
        ends_at = ends_at.replace(second=0, microsecond=0)
        if ends_at <= starts_at:
            raise ValueError("a reservation must end after it starts")
        if ends_at - starts_at > MAX_STAY:
            raise ValueError("a reservation may last at most %s" % MAX_STAY)
        self._starts_at, self._ends_at = starts_at, ends_at

    def overlaps(self, other):
        """Return True if the two reservations share any time."""
        return self._starts_at < other.ends_at and other.starts_at < self._ends_at


def conflicts(reservation, others):
    """Return the reservations in others whose slot overlaps the given one."""
    return [
        other for other in others if other is not reservation and reservation.overlaps(other)
    ]
