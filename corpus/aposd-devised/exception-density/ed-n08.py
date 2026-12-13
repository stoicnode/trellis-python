"""Runs the external image optimiser used by the asset pipeline."""

import subprocess


class ToolError(Exception):
    """The external tool could not produce a result."""

    def __init__(self, reason, message):
        super().__init__(message)
        self.reason = reason


def run_tool(arguments, input_bytes=b"", timeout=60.0):
    """Run a command and return its standard output as bytes.

    Raises ToolError if the tool cannot be started, times out or exits
    with a non-zero status.
    """
    arguments = [str(argument) for argument in arguments]
    try:
        completed = subprocess.run(
            arguments,
            input=input_bytes,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            check=True,
        )
    except OSError as error:
        raise ToolError(
            "unavailable", "%s could not be started: %s" % (arguments[0], error)
        ) from error
    except subprocess.TimeoutExpired as error:
        raise ToolError(
            "timeout", "%s did not finish within %.0fs" % (arguments[0], timeout)
        ) from error
    except subprocess.CalledProcessError as error:
        detail = (error.stderr or b"").decode("utf-8", "replace").strip()[-500:]
        raise ToolError(
            "failed",
            "%s exited with status %d: %s" % (arguments[0], error.returncode, detail),
        ) from error
    return completed.stdout


def optimise_png(data, level=2):
    """Return an optimised copy of PNG data."""
    if not 0 <= level <= 6:
        raise ValueError("level must be between 0 and 6")
    return run_tool(["pngcrush-lite", "--level", level, "--stdin", "--stdout"], data)
