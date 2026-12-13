"""Filesystem helpers used by the nightly export jobs."""

import os
import shutil
from typing import List, Optional


class FileHelper:
    """Convenience access to the file operations the export jobs need.

    Text files are read and written with the encoding given at construction.
    """

    def __init__(self, encoding: str = "utf-8") -> None:
        self.encoding = encoding

    def exists(self, path: str) -> bool:
        return os.path.exists(path)

    def is_directory(self, path: str) -> bool:
        return os.path.isdir(path)

    def read_text(self, path: str, mode: str = "r", buffering: int = -1,
                  newline: Optional[str] = None) -> str:
        with open(path, mode, buffering, encoding=self.encoding, newline=newline) as handle:
            return handle.read()

    def write_text(self, path: str, data: str, mode: str = "w",
                   newline: Optional[str] = None) -> int:
        with open(path, mode, encoding=self.encoding, newline=newline) as handle:
            return handle.write(data)

    def copy(self, source: str, destination: str, follow_symlinks: bool = True) -> str:
        return shutil.copy2(source, destination, follow_symlinks=follow_symlinks)

    def move(self, source: str, destination: str) -> str:
        return shutil.move(source, destination)

    def delete(self, path: str) -> None:
        os.remove(path)

    def make_directory(self, path: str, mode: int = 0o777, exist_ok: bool = False) -> None:
        os.makedirs(path, mode=mode, exist_ok=exist_ok)

    def list_directory(self, path: str) -> List[str]:
        return os.listdir(path)

    def join(self, *parts: str) -> str:
        return os.path.join(*parts)

    def size(self, path: str) -> int:
        return os.path.getsize(path)
