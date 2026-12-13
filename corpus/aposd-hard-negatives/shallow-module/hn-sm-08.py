"""Cluster-wide mutual exclusion for schema migrations."""

import zlib


class AdvisoryLock:
    def __init__(self, connection, name):
        self._conn = connection
        self._key = zlib.crc32(name.encode("utf-8")) - 2**31

    def try_acquire(self):
        return self._conn.execute("SELECT pg_try_advisory_lock(%s)", (self._key,)).scalar()

    def acquire(self):
        self._conn.execute("SELECT pg_advisory_lock(%s)", (self._key,))

    def release(self):
        self._conn.execute("SELECT pg_advisory_unlock(%s)", (self._key,))

    def held_by(self):
        row = self._conn.execute("SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objid = %s AND objsubid = 1", (self._key & 0xFFFFFFFF,))
        return row.scalar()

    def __enter__(self):
        self.acquire()
        return self

    def __exit__(self, *exc_info):
        self.release()


def run_migrations(connection, migrations):
    with AdvisoryLock(connection, "schema-migrations"):
        for migration in migrations:
            migration.apply(connection)
