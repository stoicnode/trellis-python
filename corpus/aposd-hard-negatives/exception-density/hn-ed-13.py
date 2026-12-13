"""Unpacks user-uploaded theme archives into the theme directory."""

import zipfile
from pathlib import PurePosixPath

MAX_FILES = 500
MAX_TOTAL_BYTES = 50 * 1024 * 1024
ALLOWED_SUFFIXES = {".css", ".html", ".json", ".png", ".svg", ".woff2"}


class UnsafeArchive(Exception):
    pass


class ArchiveTooLarge(Exception):
    pass


def check(archive: zipfile.ZipFile) -> list:
    members = archive.infolist()
    if len(members) > MAX_FILES:
        raise ArchiveTooLarge(f"{len(members)} entries, limit {MAX_FILES}")
    if sum(member.file_size for member in members) > MAX_TOTAL_BYTES:
        raise ArchiveTooLarge("uncompressed size over 50 MiB")
    for member in members:
        path = PurePosixPath(member.filename)
        if path.is_absolute() or ".." in path.parts:
            raise UnsafeArchive(f"{member.filename} points outside the theme")
        if member.external_attr >> 28 == 0o12:
            raise UnsafeArchive(f"{member.filename} is a symbolic link")
        if member.compress_size and member.file_size > 200 * member.compress_size:
            raise ArchiveTooLarge(f"{member.filename} expands more than 200-fold")
        if not member.is_dir() and path.suffix.lower() not in ALLOWED_SUFFIXES:
            raise UnsafeArchive(f"{member.filename} has a disallowed type")
    return members


def install(upload_path, target_dir):
    with zipfile.ZipFile(upload_path) as archive:
        check(archive)
        archive.extractall(target_dir)
