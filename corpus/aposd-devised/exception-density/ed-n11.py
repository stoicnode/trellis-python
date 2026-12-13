"""Optional accelerators and formats, with standard-library fallbacks."""

import json
import zlib

try:
    import orjson
except ImportError:
    orjson = None

try:
    import yaml
except ImportError:
    yaml = None

try:
    import tomllib
except ImportError:
    try:
        import tomli as tomllib
    except ImportError:
        tomllib = None

try:
    import zstandard
except ImportError:
    zstandard = None

try:
    from lxml import etree
except ImportError:
    from xml.etree import ElementTree as etree

try:
    import regex as re
except ImportError:
    import re

SUPPORTED_FORMATS = tuple(
    name for name, module in (("json", json), ("yaml", yaml), ("toml", tomllib)) if module
)
_WORD = re.compile(r"\w+")


def dumps(document):
    """Serialise a document to JSON bytes."""
    if orjson is not None:
        return orjson.dumps(document)
    return json.dumps(document, separators=(",", ":")).encode("utf-8")


def loads(text, format="json"):
    """Parse text in one of SUPPORTED_FORMATS."""
    if format not in SUPPORTED_FORMATS:
        raise ValueError("unsupported format %r (available: %s)" % (
            format, ", ".join(SUPPORTED_FORMATS)))
    if format == "yaml":
        return yaml.safe_load(text)
    if format == "toml":
        return tomllib.loads(text)
    return orjson.loads(text) if orjson is not None else json.loads(text)


def compress(data, level=3):
    """Compress bytes, returning ``(codec_name, payload)``."""
    if zstandard is not None:
        return "zstd", zstandard.ZstdCompressor(level=level).compress(data)
    return "deflate", zlib.compress(data, level)


def element_text(xml_text, tag):
    """Return the text of the first element called tag, or None."""
    element = etree.fromstring(xml_text).find(".//" + tag)
    return None if element is None else element.text


def words(text):
    return _WORD.findall(text)
