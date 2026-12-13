"""Hand-off channel between the ingest coroutine and the upload workers."""

import asyncio


class AsyncTaskChannel:
    """Carries pending upload jobs from producers to worker coroutines."""

    def __init__(self, max_size=0):
        self.max_size = max_size
        self.closed = False
        self._queue = asyncio.Queue(maxsize=max_size)

    async def _wait(self, operation, timeout):
        if timeout is None:
            return await operation
        return await asyncio.wait_for(operation, timeout)

    async def put(self, job, timeout=None):
        """Add a job, waiting up to timeout seconds for free space."""
        await self._wait(self._queue.put(job), timeout)

    def put_nowait(self, job):
        """Add a job without waiting. Raises asyncio.QueueFull."""
        self._queue.put_nowait(job)

    async def get(self, timeout=None):
        """Remove and return the next job, waiting up to timeout seconds."""
        return await self._wait(self._queue.get(), timeout)

    def get_nowait(self):
        """Remove and return a job without waiting. Raises asyncio.QueueEmpty."""
        return self._queue.get_nowait()

    def task_done(self):
        """Report that a job returned by get() has been processed."""
        self._queue.task_done()

    async def join(self):
        """Wait until task_done() has been called for every job."""
        await self._queue.join()

    def pending(self):
        """Return the number of jobs waiting."""
        return self._queue.qsize()

    def is_empty(self):
        return self._queue.empty()

    def is_full(self):
        return self._queue.full()

    def close(self):
        """Mark the channel closed."""
        self.closed = True

    def is_closed(self):
        return self.closed


async def upload_worker(channel, upload):
    """Process jobs from the channel until it is closed and drained."""
    while not (channel.is_closed() and channel.is_empty()):
        try:
            job = await channel.get(timeout=0.5)
        except asyncio.TimeoutError:
            continue
        try:
            await upload(job)
        finally:
            channel.task_done()
