"""Groups individual lookups into bulk calls to the embedding service."""

import asyncio


class AsyncBatcher:
    """Combines concurrent single-item requests into batched handler calls.

    ``handler`` is an async function that takes a list of items and returns
    a list of results in the same order.
    """

    def __init__(self, handler, max_batch=64, max_delay=0.02):
        self._handler = handler
        self._max_batch = max_batch
        self._max_delay = max_delay
        self._pending = []
        self._timer = None
        self._running = set()

    async def submit(self, item):
        """Return the handler's result for item."""
        loop = asyncio.get_running_loop()
        future = loop.create_future()
        self._pending.append((item, future))
        if len(self._pending) >= self._max_batch:
            self._dispatch()
        elif self._timer is None:
            self._timer = loop.call_later(self._max_delay, self._dispatch)
        return await future

    def _dispatch(self):
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        batch, self._pending = self._pending, []
        batch = [(item, future) for item, future in batch if not future.cancelled()]
        if not batch:
            return
        task = asyncio.ensure_future(self._run(batch))
        self._running.add(task)
        task.add_done_callback(self._running.discard)

    async def _run(self, batch):
        items = [item for item, _ in batch]
        try:
            results = await self._handler(items)
            if len(results) != len(items):
                raise RuntimeError(
                    "batch handler returned %d results for %d items" % (len(results), len(items))
                )
        except asyncio.CancelledError:
            for _, future in batch:
                future.cancel()
            raise
        except Exception as error:
            for _, future in batch:
                if not future.done():
                    future.set_exception(error)
            return
        for (_, future), result in zip(batch, results):
            if not future.done():
                future.set_result(result)
