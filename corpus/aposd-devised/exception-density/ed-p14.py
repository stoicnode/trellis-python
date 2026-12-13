"""Image dimensions for the gallery layout engine."""

import logging
import struct

logger = logging.getLogger(__name__)

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
UNKNOWN_SIZE = (0, 0)


def _read_header(path):
    with open(path, "rb") as handle:
        return handle.read(24)


def image_size(path):
    """Return ``(width, height)`` of the PNG file at path.

    The size is read from the IHDR chunk without decoding the image.
    """
    try:
        header = _read_header(path)
        if not header.startswith(_PNG_SIGNATURE):
            raise ValueError("not a PNG file")
        _, chunk_type = struct.unpack(">I4s", header[8:16])
        if chunk_type != b"IHDR":
            raise LookupError("first chunk is not IHDR")
        width, height = struct.unpack(">II", header[16:24])
        return width, height
    except FileNotFoundError:
        return UNKNOWN_SIZE
    except IsADirectoryError:
        return UNKNOWN_SIZE
    except PermissionError:
        logger.debug("cannot read %s", path)
        return UNKNOWN_SIZE
    except OSError:
        logger.debug("cannot read %s", path)
        return UNKNOWN_SIZE
    except struct.error:
        return UNKNOWN_SIZE
    except ValueError:
        return UNKNOWN_SIZE
    except LookupError:
        return UNKNOWN_SIZE


def scaled_widths(paths, row_height):
    """Return the width each image takes when scaled to row_height."""
    widths = []
    for path in paths:
        width, height = image_size(path)
        widths.append(round(width * row_height / height) if height else row_height)
    return widths


def layout_rows(paths, page_width, row_height=180, gap=8):
    """Split images into rows that fit page_width; returns lists of paths."""
    rows, current, used = [], [], 0
    for path, width in zip(paths, scaled_widths(paths, row_height)):
        needed = width if not current else width + gap
        if current and used + needed > page_width:
            rows.append(current)
            current, used, needed = [], 0, width
        current.append(path)
        used += needed
    if current:
        rows.append(current)
    return rows
