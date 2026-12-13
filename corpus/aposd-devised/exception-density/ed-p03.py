"""Parser for pipe-delimited stock movement records.

Each record looks like ``sku|warehouse|quantity|unit_cost|yyyy-mm-dd``.
"""

from datetime import date


class RecordError(Exception):
    """Base class for record problems."""


class MissingFieldError(RecordError):
    pass


class BadQuantityError(RecordError):
    pass


class BadCostError(RecordError):
    pass


class BadDateError(RecordError):
    pass


def parse_record(line):
    """Parse one record line into a dict."""
    fields = line.split("|")
    try:
        sku = fields[0]
        warehouse = fields[1]
    except IndexError:
        raise MissingFieldError("record has no warehouse: %r" % line)
    try:
        quantity = int(fields[2])
    except IndexError:
        raise MissingFieldError("record has no quantity: %r" % line)
    except ValueError:
        raise BadQuantityError("quantity is not an integer: %r" % line)
    try:
        unit_cost = float(fields[3])
    except IndexError:
        raise MissingFieldError("record has no unit cost: %r" % line)
    except ValueError:
        raise BadCostError("unit cost is not a number: %r" % line)
    try:
        moved_on = date.fromisoformat(fields[4])
    except IndexError:
        raise MissingFieldError("record has no date: %r" % line)
    except ValueError:
        raise BadDateError("date is not ISO formatted: %r" % line)
    return {"sku": sku, "warehouse": warehouse, "quantity": quantity,
            "unit_cost": unit_cost, "moved_on": moved_on}
