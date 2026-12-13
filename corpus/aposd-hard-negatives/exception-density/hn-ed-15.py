"""Discovers and loads report plugins from installed distributions."""

import logging
from importlib.metadata import entry_points

log = logging.getLogger(__name__)
API_VERSION = 4


class DuplicatePlugin(Exception):
    pass


class IncompatiblePlugin(Exception):
    pass


class MissingPlugin(Exception):
    pass


def _check(name, plugin):
    required = getattr(plugin, "API_VERSION", None)
    if required != API_VERSION:
        raise IncompatiblePlugin(f"{name} targets API {required}, host provides {API_VERSION}")
    if not callable(getattr(plugin, "render", None)):
        raise IncompatiblePlugin(f"{name} has no render()")


def _register(registry, name, plugin):
    if name in registry:
        raise DuplicatePlugin(f"{name} is provided by more than one distribution")
    registry[name] = plugin


def load_plugins(group="reports.plugins", required=()):
    registry, broken = {}, {}
    for entry in entry_points(group=group):
        try:
            plugin = entry.load()
            _check(entry.name, plugin)
        except IncompatiblePlugin as error:
            broken[entry.name] = str(error)
            continue
        except ImportError as error:
            log.warning("plugin %s failed to import: %s", entry.name, error)
            broken[entry.name] = f"import failed: {error}"
            continue
        _register(registry, entry.name, plugin)
    missing = [name for name in required if name not in registry]
    if missing:
        raise MissingPlugin(", ".join(f"{name} ({broken.get(name, 'not installed')})" for name in missing))
    return registry, broken
