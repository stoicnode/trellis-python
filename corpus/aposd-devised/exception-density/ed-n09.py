"""Command-line entry point for the ``mirror-sync`` tool."""

import argparse
import json
import socket
import sys

from mirror_sync.transport import SshTransfer

EXIT_OK = 0
EXIT_USAGE = 64
EXIT_BAD_DATA = 65
EXIT_NO_INPUT = 66
EXIT_UNAVAILABLE = 69
EXIT_TIMEOUT = 75
EXIT_NO_PERMISSION = 77
EXIT_CONFIG = 78
EXIT_INTERRUPTED = 130


class ConfigError(Exception):
    """The configuration file is present but cannot be used."""


def build_parser():
    parser = argparse.ArgumentParser(prog="mirror-sync", description="Mirror a directory tree.")
    parser.add_argument("source", help="directory to copy from")
    parser.add_argument("target", help="host:path to copy to")
    parser.add_argument("-c", "--config", default="mirror-sync.json", help="settings file")
    parser.add_argument("-n", "--dry-run", action="store_true", help="show what would be copied")
    parser.add_argument("-q", "--quiet", action="store_true", help="print errors only")
    return parser


def load_config(path):
    """Read the settings file and return its contents with defaults applied."""
    with open(path, encoding="utf-8") as handle:
        settings = json.load(handle)
    if not isinstance(settings, dict):
        raise ConfigError("%s: top level must be an object" % path)
    settings.setdefault("timeout", 30)
    settings.setdefault("exclude", [])
    if not isinstance(settings["timeout"], (int, float)) or settings["timeout"] <= 0:
        raise ConfigError("%s: timeout must be a positive number" % path)
    if not isinstance(settings["exclude"], list):
        raise ConfigError("%s: exclude must be a list of patterns" % path)
    return settings


def run(arguments, settings, transfer):
    """Copy the tree and return the number of files transferred."""
    host, separator, remote_path = arguments.target.partition(":")
    if not separator or not host or not remote_path:
        raise ConfigError("target must look like host:path, got %r" % arguments.target)
    plan = transfer.plan(arguments.source, host, remote_path, settings["exclude"])
    if arguments.dry_run:
        for entry in plan:
            print(entry)
        return 0
    return transfer.execute(plan, timeout=settings["timeout"])


def main(argv=None, open_transfer=SshTransfer):
    """Run the tool and return its process exit status."""
    arguments = build_parser().parse_args(argv)

    def fail(status, message):
        print("mirror-sync: %s" % message, file=sys.stderr)
        return status

    try:
        settings = load_config(arguments.config)
        copied = run(arguments, settings, open_transfer())
    except ConfigError as error:
        return fail(EXIT_CONFIG, error)
    except json.JSONDecodeError as error:
        return fail(EXIT_BAD_DATA, "%s is not valid JSON (line %d)" % (arguments.config, error.lineno))
    except FileNotFoundError as error:
        return fail(EXIT_NO_INPUT, "%s does not exist" % error.filename)
    except PermissionError as error:
        return fail(EXIT_NO_PERMISSION, "permission denied: %s" % error.filename)
    except (socket.timeout, TimeoutError):
        return fail(EXIT_TIMEOUT, "%s did not answer in time; try again later" % arguments.target)
    except ConnectionError as error:
        return fail(EXIT_UNAVAILABLE, "cannot reach %s: %s" % (arguments.target, error))
    except KeyboardInterrupt:
        return fail(EXIT_INTERRUPTED, "interrupted")
    if not arguments.quiet:
        print("%d file(s) copied" % copied)
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
