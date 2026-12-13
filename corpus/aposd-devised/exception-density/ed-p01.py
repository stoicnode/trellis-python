"""Helpers for reading and removing generated report files."""

import logging
import os

logger = logging.getLogger(__name__)


class ReportMissing(Exception):
    """The report file does not exist."""


class ReportIsDirectory(Exception):
    """The report path names a directory."""


class ReportNotAccessible(Exception):
    """The report file cannot be read or removed."""


class ReportNotText(Exception):
    """The report file is not valid UTF-8."""


def read_report(path):
    """Return the text of a report file."""
    try:
        with open(path, "rb") as handle:
            raw = handle.read()
    except FileNotFoundError as error:
        raise ReportMissing(path) from error
    except IsADirectoryError as error:
        raise ReportIsDirectory(path) from error
    except PermissionError as error:
        raise ReportNotAccessible(path) from error
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ReportNotText(path) from error


def remove_report(path):
    """Delete a report file."""
    try:
        os.remove(path)
    except FileNotFoundError:
        raise ReportMissing(path)
    except IsADirectoryError:
        raise ReportIsDirectory(path)
    except PermissionError:
        raise ReportNotAccessible(path)


def load_reports(paths):
    """Return a dict mapping each path to its text ('' when unavailable)."""
    reports = {}
    for path in paths:
        try:
            reports[path] = read_report(path)
        except ReportMissing:
            reports[path] = ""
        except ReportIsDirectory:
            reports[path] = ""
        except ReportNotAccessible:
            logger.warning("cannot read report %s", path)
            reports[path] = ""
        except ReportNotText:
            logger.warning("report %s is not text", path)
            reports[path] = ""
    return reports


def purge_reports(paths):
    """Delete the given reports and return how many were removed."""
    removed = 0
    for path in paths:
        try:
            remove_report(path)
            removed += 1
        except ReportMissing:
            pass
        except ReportIsDirectory:
            pass
        except ReportNotAccessible:
            logger.warning("cannot remove report %s", path)
    return removed
