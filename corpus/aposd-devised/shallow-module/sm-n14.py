"""Cron-style schedules for the maintenance job runner."""

from datetime import timedelta

_FIELDS = (("minute", 0, 59), ("hour", 0, 23), ("day", 1, 31), ("month", 1, 12),
           ("weekday", 0, 6))
_ALIASES = {
    "@hourly": "0 * * * *",
    "@daily": "0 0 * * *",
    "@weekly": "0 0 * * 0",
    "@monthly": "0 0 1 * *",
}
_SEARCH_YEARS = 8


def _parse_field(text, name, low, high):
    values = set()
    for part in text.split(","):
        span, slash, step_text = part.partition("/")
        if span == "*":
            first, last = low, high
        elif "-" in span:
            first_text, _, last_text = span.partition("-")
            first, last = _number(first_text, name), _number(last_text, name)
        else:
            first = _number(span, name)
            last = high if slash else first
        step = _number(step_text, name) if slash else 1
        if step < 1 or not low <= first <= last <= high:
            raise ValueError("%s field is out of range: %r" % (name, part))
        values.update(range(first, last + 1, step))
    return frozenset(values)


def _number(text, name):
    if not text.isdigit():
        raise ValueError("%s field is not a number: %r" % (name, text))
    return int(text)


def _parse(expression):
    text = expression.strip().lower()
    parts = _ALIASES.get(text, text).split()
    if len(parts) != len(_FIELDS):
        raise ValueError("expected five fields, got %r" % expression)
    return tuple(
        _parse_field(part, name, low, high) for part, (name, low, high) in zip(parts, _FIELDS)
    )


def _matches(fields, moment):
    minutes, hours, days, months, weekdays = fields
    return (moment.minute in minutes and moment.hour in hours and moment.day in days
            and moment.month in months and (moment.weekday() + 1) % 7 in weekdays)


def _next_match(fields, after):
    minutes, hours, days, months, weekdays = fields
    moment = after.replace(second=0, microsecond=0) + timedelta(minutes=1)
    last_year = after.year + _SEARCH_YEARS
    while moment.year <= last_year:
        if moment.month not in months:
            if moment.month == 12:
                moment = moment.replace(year=moment.year + 1, month=1, day=1, hour=0, minute=0)
            else:
                moment = moment.replace(month=moment.month + 1, day=1, hour=0, minute=0)
        elif moment.day not in days or (moment.weekday() + 1) % 7 not in weekdays:
            moment = moment.replace(hour=0, minute=0) + timedelta(days=1)
        elif moment.hour not in hours:
            moment = moment.replace(minute=0) + timedelta(hours=1)
        elif moment.minute not in minutes:
            moment += timedelta(minutes=1)
        else:
            return moment
    return None


def _upcoming(fields, after, count):
    moments = []
    moment = _next_match(fields, after)
    while moment is not None and len(moments) < count:
        moments.append(moment)
        moment = _next_match(fields, moment)
    return moments


class Schedule:
    """When a job runs, given as a five-field cron expression."""

    def __init__(self, expression):
        self._fields = _parse(expression)

    def matches(self, moment):
        return _matches(self._fields, moment)

    def next_after(self, moment):
        """Return the first run time later than moment, or None."""
        return _next_match(self._fields, moment)

    def upcoming(self, moment, count=5):
        return _upcoming(self._fields, moment, count)


def due_jobs(schedules, now):
    """Return the names of the jobs in a name -> Schedule dict due now."""
    return sorted(name for name, schedule in schedules.items() if schedule.matches(now))
