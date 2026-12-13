"""Nightly maintenance for the media library."""

import contextlib
import logging
import os
import time

logger = logging.getLogger(__name__)


def rebuild_thumbnail(library, item):
    """Regenerate the thumbnail of one library item."""
    with contextlib.suppress(Exception):
        image = library.load_original(item)
        thumbnail = image.resize(library.thumbnail_size)
        library.store_thumbnail(item, thumbnail)


def refresh_metadata(library, item):
    """Re-read the embedded metadata of an item and save it."""
    with contextlib.suppress(Exception):
        item.metadata = library.read_metadata(item)
        item.checked_at = time.time()
        library.save(item)


def remove_orphans(library, directory):
    """Delete files in directory that no library item refers to.

    Returns the number of files removed.
    """
    removed = 0
    with contextlib.suppress(Exception):
        for name in os.listdir(directory):
            with contextlib.suppress(Exception):
                if not library.refers_to(name):
                    os.unlink(os.path.join(directory, name))
                    removed += 1
    return removed


def run_maintenance(library, directory):
    """Run every maintenance step and return a summary dict."""
    started = time.monotonic()
    processed = 0
    try:
        for item in library.items():
            rebuild_thumbnail(library, item)
            refresh_metadata(library, item)
            processed += 1
    except Exception:
        logger.warning("maintenance stopped after %d items", processed)
    removed = remove_orphans(library, directory)
    with contextlib.suppress(Exception):
        library.compact()
    elapsed = time.monotonic() - started
    logger.info("maintenance: %d items, %d orphans removed, %.1fs", processed, removed, elapsed)
    return {"processed": processed, "removed": removed, "seconds": elapsed}
