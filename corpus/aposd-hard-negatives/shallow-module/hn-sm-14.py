"""File access for build steps, confined to the step's workspace."""

import os
from pathlib import Path


def _inside(root: Path, relative: str) -> Path:
    target = (root / relative).resolve()
    if os.path.commonpath([root, target]) != str(root):
        raise PermissionError(f"{relative} escapes the workspace")
    return target


class Workspace:
    def __init__(self, root):
        self.root = Path(root).resolve()

    def read(self, relative: str) -> str:
        return _inside(self.root, relative).read_text(encoding="utf-8")

    def write(self, relative: str, text: str) -> None:
        target = _inside(self.root, relative)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def exists(self, relative: str) -> bool:
        return _inside(self.root, relative).exists()

    def remove(self, relative: str) -> None:
        _inside(self.root, relative).unlink(missing_ok=True)
