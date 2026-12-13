"""Parser for human-friendly durations such as ``1h 30m`` or ``2.5d``."""

_UNIT_SECONDS = {
    "ms": 0.001,
    "s": 1.0,
    "m": 60.0,
    "h": 3600.0,
    "d": 86400.0,
    "w": 604800.0,
}


class DurationSyntaxError(ValueError):
    """The text is not a duration; ``position`` is the offending offset."""

    def __init__(self, message, text, position):
        super().__init__("%s at offset %d in %r" % (message, position, text))
        self.text = text
        self.position = position


def parse_duration(text):
    """Return the number of seconds described by text.

    Accepts one or more ``<number><unit>`` terms in any order, with optional
    whitespace between them; case is ignored and a bare number means seconds.
    """
    source = text.strip().lower()
    if not source:
        raise DurationSyntaxError("empty duration", text, 0)
    total = 0.0
    seen_units = set()
    position = 0
    while position < len(source):
        if source[position].isspace():
            position += 1
            continue
        start = position
        while position < len(source) and (source[position].isdigit() or source[position] == "."):
            position += 1
        number = source[start:position]
        if not number:
            raise DurationSyntaxError("expected a number", text, start)
        if number.count(".") > 1 or number == ".":
            raise DurationSyntaxError("malformed number", text, start)
        unit_start = position
        while position < len(source) and source[position].isalpha():
            position += 1
        unit = source[unit_start:position] or "s"
        if unit not in _UNIT_SECONDS:
            raise DurationSyntaxError("unknown unit %r" % unit, text, unit_start)
        if unit in seen_units:
            raise DurationSyntaxError("unit %r given twice" % unit, text, unit_start)
        seen_units.add(unit)
        total += float(number) * _UNIT_SECONDS[unit]
    return total


def duration_or_default(text, default):
    """Parse an optional setting, using default when it is absent or blank."""
    if text is None or not text.strip():
        return default
    return parse_duration(text)
