"""Release version numbers for the plugin registry."""

import re
from dataclasses import dataclass
from functools import total_ordering
from typing import Tuple

_PATTERN = re.compile(r"^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.]+))?$")


@total_ordering
@dataclass(frozen=True, eq=False)
class Version:
    """A semantic version such as ``2.4.1`` or ``3.0.0-rc.2``."""

    major: int
    minor: int = 0
    patch: int = 0
    prerelease: str = ""

    @classmethod
    def parse(cls, text: str) -> "Version":
        """Read a version from text such as ``v2.4`` or ``3.0.0-rc.2``."""
        match = _PATTERN.match(text.strip())
        if match is None:
            raise ValueError("not a version number: %r" % text)
        major, minor, patch, prerelease = match.groups()
        return cls(int(major), int(minor or 0), int(patch or 0), prerelease or "")

    def bump_major(self) -> "Version":
        """Return the next major version."""
        return Version(self.major + 1)

    def bump_minor(self) -> "Version":
        """Return the next minor version."""
        return Version(self.major, self.minor + 1)

    def bump_patch(self) -> "Version":
        if self.prerelease:
            return Version(self.major, self.minor, self.patch)
        return Version(self.major, self.minor, self.patch + 1)

    def next_prerelease(self, label: str = "rc") -> "Version":
        """Return the following pre-release, e.g. rc.1 -> rc.2."""
        name, _, number = self.prerelease.partition(".")
        if name == label and number.isdigit():
            return Version(self.major, self.minor, self.patch, "%s.%d" % (label, int(number) + 1))
        base = self if self.prerelease else self.bump_patch()
        return Version(base.major, base.minor, base.patch, label + ".1")

    def is_stable(self) -> bool:
        """Return True for a 1.0 or later release that is not a pre-release."""
        return self.major > 0 and not self.prerelease

    def is_compatible_with(self, other: "Version") -> bool:
        """True if code written for other works with this version."""
        if self.major != other.major:
            return False
        if self.major == 0:
            return self.minor == other.minor and self >= other
        return self >= other

    def satisfies(self, requirement: str) -> bool:
        """Check a requirement such as ``>=1.2, <2`` or ``~1.4``."""
        for clause in requirement.split(","):
            clause = clause.strip()
            if not clause:
                continue
            if clause.startswith("~"):
                if not self.is_compatible_with(Version.parse(clause[1:])):
                    return False
                continue
            for operator in (">=", "<=", "==", "!=", ">", "<"):
                if clause.startswith(operator):
                    break
            else:
                operator, clause = "==", "==" + clause
            wanted = Version.parse(clause[len(operator):])
            if not {
                ">=": self >= wanted, "<=": self <= wanted, "==": self == wanted,
                "!=": self != wanted, ">": self > wanted, "<": self < wanted,
            }[operator]:
                return False
        return True

    def _key(self) -> Tuple:
        parts = tuple(
            (0, int(part), "") if part.isdigit() else (1, 0, part)
            for part in self.prerelease.split(".") if part
        )
        return (self.major, self.minor, self.patch, not self.prerelease, parts)

    def __eq__(self, other: object) -> bool:
        return isinstance(other, Version) and self._key() == other._key()

    def __lt__(self, other: "Version") -> bool:
        return self._key() < other._key()

    def __hash__(self) -> int:
        return hash(self._key())

    def __str__(self) -> str:
        text = "%d.%d.%d" % (self.major, self.minor, self.patch)
        return text + ("-" + self.prerelease if self.prerelease else "")
