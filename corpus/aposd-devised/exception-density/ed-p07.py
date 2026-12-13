"""Mirrors a build output tree into the publish directory."""

import os
import shutil


def ensure_directory(path):
    """Create path as a directory unless it already is one."""
    try:
        os.mkdir(path)
    except FileExistsError:
        if not os.path.isdir(path):
            raise
    except FileNotFoundError:
        parent = os.path.dirname(path)
        if not parent or parent == path:
            raise
        ensure_directory(parent)
        os.mkdir(path)


def remove_file(path):
    """Delete a file that is expected to exist."""
    os.unlink(path)


def copy_file(source, destination):
    """Copy source to destination, creating the parent directory on demand."""
    try:
        shutil.copyfile(source, destination)
    except FileNotFoundError:
        if not os.path.exists(source):
            raise
        ensure_directory(os.path.dirname(destination))
        shutil.copyfile(source, destination)


def list_files(root):
    """Return the relative paths of all files under root."""
    found = set()
    try:
        os.listdir(root)
    except FileNotFoundError:
        return found
    except NotADirectoryError:
        return found
    for directory, _, names in os.walk(root):
        for name in names:
            found.add(os.path.relpath(os.path.join(directory, name), root))
    return found


def mirror(source_root, target_root):
    """Make target_root contain exactly the files of source_root.

    Files that are no longer in the source are deleted from the target.
    Returns the number of files copied.
    """
    try:
        ensure_directory(target_root)
    except FileExistsError:
        remove_file(target_root)
        ensure_directory(target_root)

    wanted = list_files(source_root)
    present = list_files(target_root)

    for relative in sorted(present - wanted):
        try:
            remove_file(os.path.join(target_root, relative))
        except FileNotFoundError:
            pass
        try:
            os.rmdir(os.path.dirname(os.path.join(target_root, relative)))
        except OSError:
            pass

    copied = 0
    for relative in sorted(wanted):
        try:
            copy_file(os.path.join(source_root, relative), os.path.join(target_root, relative))
            copied += 1
        except FileNotFoundError:
            continue
        except IsADirectoryError:
            shutil.rmtree(os.path.join(target_root, relative))
            copy_file(os.path.join(source_root, relative), os.path.join(target_root, relative))
            copied += 1
    return copied
