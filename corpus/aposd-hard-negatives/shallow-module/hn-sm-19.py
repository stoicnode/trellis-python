import asyncio
import struct

from .transport import Transport

_HEADER = struct.Struct(">HI")


class FramedChannel:
    """Message channel over a byte transport; each message keeps its boundaries."""

    def __init__(self, transport: Transport):
        self._transport = transport
        self._send_lock = asyncio.Lock()

    async def send(self, kind: int, payload: bytes) -> None:
        async with self._send_lock:
            await self._transport.write(_HEADER.pack(kind, len(payload)) + payload)

    async def receive(self) -> tuple[int, bytes]:
        kind, size = _HEADER.unpack(await self._transport.read_exactly(_HEADER.size))
        return kind, await self._transport.read_exactly(size)

    async def close(self) -> None:
        await self._transport.write(_HEADER.pack(0, 0))
        await self._transport.close()
