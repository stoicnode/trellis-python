"""Scoped resources for the import pipeline."""

import contextlib
import shutil
import sqlite3
import tempfile


@contextlib.contextmanager
def transaction(connection):
    """Run the body in one database transaction."""
    connection.execute("BEGIN")
    try:
        yield connection
    except BaseException:
        connection.rollback()
        raise
    else:
        connection.commit()


@contextlib.contextmanager
def scratch_directory(prefix="import-"):
    """Provide a temporary directory that is removed afterwards."""
    path = tempfile.mkdtemp(prefix=prefix)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


def import_rows(database_path, table, rows):
    """Insert rows into table, all or nothing."""
    rows = list(rows)
    if not rows:
        return 0
    if not table.isidentifier():
        raise ValueError("invalid table name: %r" % table)
    placeholders = ", ".join("?" for _ in rows[0])
    statement = "INSERT INTO %s VALUES (%s)" % (table, placeholders)
    connection = sqlite3.connect(database_path, isolation_level=None)
    try:
        with transaction(connection):
            connection.executemany(statement, rows)
    finally:
        connection.close()
    return len(rows)
