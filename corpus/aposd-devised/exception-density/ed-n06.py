"""Background delivery of outgoing webhooks."""

import asyncio
import logging

logger = logging.getLogger(__name__)


class WebhookDispatcher:
    """Delivers queued webhook events with a fixed number of workers."""

    def __init__(self, deliver, concurrency=4):
        self._deliver = deliver
        self._concurrency = concurrency
        self._queue = asyncio.Queue()
        self._workers = []

    def enqueue(self, event):
        """Schedule an event for delivery."""
        self._queue.put_nowait(event)

    async def start(self):
        """Start the worker tasks."""
        self._workers = [
            asyncio.ensure_future(self._work()) for _ in range(self._concurrency)
        ]

    async def stop(self, drain=True):
        """Stop the workers."""
        if drain:
            await self._queue.join()
        for worker in self._workers:
            worker.cancel()
        await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers = []

    async def _work(self):
        while True:
            event = await self._queue.get()
            try:
                await self._deliver(event)
            except asyncio.CancelledError:
                self._queue.put_nowait(event)
                raise
            except Exception:
                logger.exception("delivery failed for event %r", event)
            finally:
                self._queue.task_done()
