"""Worker loop for the background job queue."""

import logging
import traceback

from .queue import JobQueue
from .registry import handler_for

log = logging.getLogger("jobs.worker")
SUPPORTED_SCHEMA = 3


class RetryLater(Exception):
    def __init__(self, delay_seconds=60):
        super().__init__(f"retry in {delay_seconds}s")
        self.delay_seconds = delay_seconds


class JobCancelled(Exception):
    pass


class UnknownJobType(Exception):
    pass


def _handler(job):
    handler = handler_for(job.type)
    if handler is None:
        raise UnknownJobType(job.type)
    return handler


def ensure_not_cancelled(cancelled):
    if cancelled():
        raise JobCancelled()


def _payload(job):
    if job.schema_version > SUPPORTED_SCHEMA:
        raise RetryLater(delay_seconds=300)
    return job.payload


def run_one(queue: JobQueue, job) -> None:
    try:
        _handler(job)(_payload(job), cancelled=lambda: queue.is_cancelled(job.id))
    except RetryLater as retry:
        queue.requeue(job.id, delay=retry.delay_seconds)
    except JobCancelled:
        queue.mark_cancelled(job.id)
    except UnknownJobType:
        queue.dead_letter(job.id, reason="no handler registered")
    except Exception:
        log.exception("job %s failed", job.id)
        queue.mark_failed(job.id, traceback.format_exc(limit=20))
    else:
        queue.mark_done(job.id)


def work(queue: JobQueue, stop) -> None:
    while not stop.is_set():
        job = queue.claim(timeout=5)
        if job is not None:
            run_one(queue, job)
