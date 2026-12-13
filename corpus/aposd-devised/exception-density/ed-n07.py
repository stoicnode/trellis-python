"""File utilities for the thumbnail cache directory."""

import contextlib
import os
from pathlib import Path


def read_bytes_or_none(path):
    """Return the contents of path, or None if there is no such file."""
    with contextlib.suppress(FileNotFoundError):
        return Path(path).read_bytes()
    return None


def write_atomically(path, data):
    """Replace path with data without exposing a half-written file."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + ".%d.part" % os.getpid())
    try:
        with open(temporary, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def discard(path):
    """Make sure path does not exist."""
    Path(path).unlink(missing_ok=True)


def prune(directory, max_bytes):
    """Delete the oldest files; returns the bytes freed."""
    entries = []
    with contextlib.suppress(FileNotFoundError):
        with os.scandir(directory) as scan:
            for entry in scan:
                with contextlib.suppress(FileNotFoundError):
                    if entry.is_file(follow_symlinks=False):
                        info = entry.stat(follow_symlinks=False)
                        entries.append((info.st_mtime, info.st_size, entry.path))
    total = sum(size for _, size, _ in entries)
    freed = 0
    for _, size, path in sorted(entries):
        if total - freed <= max_bytes:
            break
        discard(path)
        freed += size
    return freed
