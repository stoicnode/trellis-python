"""Single-writer lock files for the nightly export."""

import contextlib
import os
import time


class LockHeld(Exception):
    def __init__(self, pid):
        super().__init__(f"export already running as pid {pid}")
        self.pid = pid


class LockLost(Exception):
    pass


class LockTimeout(Exception):
    pass


def _pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _owner(path):
    with contextlib.suppress(FileNotFoundError), open(path) as handle:
        return int(handle.read().strip() or 0)
    return 0


def acquire(path):
    for _ in range(2):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
        except FileExistsError:
            owner = _owner(path)
        else:
            os.write(fd, str(os.getpid()).encode())
            os.close(fd)
            return
        if owner and _pid_alive(owner):
            raise LockHeld(owner)
        with contextlib.suppress(FileNotFoundError):
            os.unlink(path)
    raise LockHeld(_owner(path))


def release(path):
    if _owner(path) != os.getpid():
        raise LockLost(path)
    os.unlink(path)


@contextlib.contextmanager
def exclusive(path, wait=0.0, poll=0.5):
    deadline = time.monotonic() + wait
    while True:
        try:
            acquire(path)
            break
        except LockHeld as held:
            holder = held.pid
        if time.monotonic() >= deadline:
            raise LockTimeout(f"pid {holder} still holds {path} after {wait}s")
        time.sleep(poll)
    try:
        yield
    finally:
        release(path)
