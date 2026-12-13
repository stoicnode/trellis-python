"""Runs third-party export plugins after a build completes."""

import importlib
import logging
from dataclasses import dataclass, field
from typing import List

logger = logging.getLogger(__name__)


@dataclass
class PluginReport:
    """Outcome of running every configured plugin."""

    succeeded: List[str] = field(default_factory=list)
    failed: List[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.failed


def run_plugins(module_names, build):
    """Call ``export(build)`` in each named plugin module."""
    report = PluginReport()
    for name in module_names:
        try:
            plugin = importlib.import_module(name)
            plugin.export(build)
        except Exception:
            logger.exception("export plugin %s failed", name)
            report.failed.append(name)
        else:
            report.succeeded.append(name)
    return report
