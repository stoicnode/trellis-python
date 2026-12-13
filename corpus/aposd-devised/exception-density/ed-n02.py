"""Document persistence for the notes application."""

import json
import os
import tempfile
import threading


class StorageError(Exception):
    """A document could not be read from or written to disk."""


class DocumentStore:
    """Stores each document as a JSON file in one directory."""

    def __init__(self, directory):
        self._directory = directory
        self._write_lock = threading.Lock()

    def load(self, name):
        """Return the document called name, or None if it was never saved."""
        path = self._path(name)
        try:
            with open(path, encoding="utf-8") as handle:
                return json.load(handle)
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as error:
            raise StorageError("cannot load document %r: %s" % (name, error)) from error

    def save(self, name, document):
        """Write the document, replacing any previous version."""
        path = self._path(name)
        with self._write_lock:
            try:
                os.makedirs(self._directory, exist_ok=True)
                descriptor, temporary = tempfile.mkstemp(dir=self._directory, suffix=".tmp")
                try:
                    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                        json.dump(document, handle, indent=2, sort_keys=True)
                        handle.flush()
                        os.fsync(handle.fileno())
                    os.replace(temporary, path)
                finally:
                    if os.path.exists(temporary):
                        os.unlink(temporary)
            except (OSError, TypeError, ValueError) as error:
                raise StorageError("cannot save document %r: %s" % (name, error)) from error

    def names(self):
        """Return the names of all saved documents."""
        try:
            entries = os.listdir(self._directory)
        except FileNotFoundError:
            return []
        except OSError as error:
            raise StorageError("cannot list documents: %s" % error) from error
        return sorted(entry[:-5] for entry in entries if entry.endswith(".json"))

    def _path(self, name):
        if not name or os.sep in name or name.startswith("."):
            raise ValueError("invalid document name: %r" % name)
        return os.path.join(self._directory, name + ".json")
