"""Decoder for the telemetry uplink frame format."""

import struct
import zlib

MAGIC = b"\xa5\x5a"
MAX_PAYLOAD = 4096
HEADER = struct.Struct(">2sBBH")


class FrameError(Exception):
    pass


class TruncatedFrame(FrameError):
    pass


class CorruptFrame(FrameError):
    pass


def decode(buffer: bytes):
    if len(buffer) < HEADER.size + 4:
        raise TruncatedFrame(len(buffer))
    magic, version, kind, size = HEADER.unpack_from(buffer)
    if magic != MAGIC:
        raise CorruptFrame("bad magic")
    if version != 2:
        raise CorruptFrame(f"unsupported version {version}")
    if size > MAX_PAYLOAD:
        raise CorruptFrame(f"payload of {size} bytes exceeds {MAX_PAYLOAD}")
    end = HEADER.size + size
    if len(buffer) < end + 4:
        raise TruncatedFrame(len(buffer))
    payload = buffer[HEADER.size:end]
    (checksum,) = struct.unpack_from(">I", buffer, end)
    if zlib.crc32(payload) != checksum:
        raise CorruptFrame("checksum mismatch")
    return kind, payload, buffer[end + 4:]


def split_frames(stream: bytes):
    frames = []
    while stream:
        try:
            kind, payload, stream = decode(stream)
        except TruncatedFrame:
            break
        frames.append((kind, payload))
    return frames, stream
