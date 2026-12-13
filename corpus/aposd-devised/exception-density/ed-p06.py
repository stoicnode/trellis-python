"""Range edits on the text of a collaborative note."""


class RangeError(Exception):
    """A requested range does not lie inside the text."""


def check_range(text: str, start: int, end: int) -> None:
    """Validate that start..end is a range inside text."""
    if start < 0:
        raise RangeError("start %d is before the beginning of the text" % start)
    if end > len(text):
        raise RangeError("end %d is past the end of the text (%d)" % (end, len(text)))
    if start > end:
        raise RangeError("start %d is after end %d" % (start, end))


def extract(text: str, start: int, end: int) -> str:
    """Return the characters of text in start..end."""
    check_range(text, start, end)
    return text[start:end]


def delete(text: str, start: int, end: int) -> str:
    """Return text with the characters in start..end removed."""
    check_range(text, start, end)
    return text[:start] + text[end:]


def insert(text: str, position: int, fragment: str) -> str:
    """Return text with fragment inserted at position."""
    check_range(text, position, position)
    return text[:position] + fragment + text[position:]
