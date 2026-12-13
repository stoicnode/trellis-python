"""Loads worker pool settings from a JSON file."""

import json
import logging

logger = logging.getLogger(__name__)

DEFAULT_WORKERS = 4
DEFAULT_QUEUE_SIZE = 100
DEFAULT_TIMEOUT = 30.0
DEFAULT_NAME = "default"


def load_pool_settings(path):
    """Return a dict of pool settings read from path.

    The result always has the keys ``workers``, ``queue_size``, ``timeout``,
    ``name`` and ``tags``.
    """
    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
    except FileNotFoundError:
        logger.info("no settings file at %s", path)
        text = "{}"
    except PermissionError:
        logger.warning("settings file %s is not readable", path)
        text = "{}"

    try:
        raw = json.loads(text)
    except json.JSONDecodeError:
        logger.warning("settings file %s is not valid JSON", path)
        raw = {}

    settings = {}

    try:
        settings["workers"] = int(raw["workers"])
    except KeyError:
        settings["workers"] = DEFAULT_WORKERS
    except (TypeError, ValueError):
        logger.warning("workers is not an integer")
        settings["workers"] = DEFAULT_WORKERS

    try:
        settings["queue_size"] = int(raw["queue_size"])
    except KeyError:
        settings["queue_size"] = DEFAULT_QUEUE_SIZE
    except (TypeError, ValueError):
        logger.warning("queue_size is not an integer")
        settings["queue_size"] = DEFAULT_QUEUE_SIZE

    try:
        settings["timeout"] = float(raw["timeout"])
    except KeyError:
        settings["timeout"] = DEFAULT_TIMEOUT
    except (TypeError, ValueError):
        logger.warning("timeout is not a number")
        settings["timeout"] = DEFAULT_TIMEOUT

    try:
        settings["name"] = raw["name"].strip()
    except KeyError:
        settings["name"] = DEFAULT_NAME
    except AttributeError:
        logger.warning("name is not a string")
        settings["name"] = DEFAULT_NAME

    try:
        settings["tags"] = list(raw["tags"])
    except KeyError:
        settings["tags"] = []
    except TypeError:
        logger.warning("tags is not a list")
        settings["tags"] = []

    return settings
