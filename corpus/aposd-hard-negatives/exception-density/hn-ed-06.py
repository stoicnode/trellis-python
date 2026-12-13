"""Run an external formatter over staged files."""

import subprocess
from pathlib import Path


class FormatterMissing(Exception):
    """The formatter binary is not installed or not on PATH."""


class FormatterCrashed(Exception):
    def __init__(self, returncode, stderr):
        super().__init__(f"formatter exited with {returncode}")
        self.returncode = returncode
        self.stderr = stderr


class FormatterTimedOut(Exception):
    pass


def _run(argv, timeout):
    try:
        return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=True)
    except FileNotFoundError as error:
        raise FormatterMissing(argv[0]) from error
    except subprocess.TimeoutExpired as error:
        raise FormatterTimedOut(f"{argv[0]} took longer than {timeout}s") from error
    except subprocess.CalledProcessError as error:
        raise FormatterCrashed(error.returncode, error.stderr) from error


def version(binary="ruff"):
    return _run([binary, "--version"], timeout=5).stdout.split()[-1]


def format_files(paths, binary="ruff", timeout=60):
    if not paths:
        return []
    before = {path: Path(path).read_bytes() for path in paths}
    _run([binary, "format", *map(str, paths)], timeout=timeout)
    return [path for path in paths if Path(path).read_bytes() != before[path]]


def check_files(paths, binary="ruff", timeout=60):
    try:
        _run([binary, "format", "--check", *map(str, paths)], timeout=timeout)
    except FormatterCrashed as crashed:
        if crashed.returncode == 1:
            return False
        raise
    return True
