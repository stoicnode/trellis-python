"""Parses version constraints in package manifests ("^1.4", ">=2.0,<3", "~0.9.1")."""

import re

_VERSION = re.compile(r"^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?$")
_OPERATORS = ("^", "~", ">=", "<=", ">", "<", "==")


class ConstraintSyntaxError(ValueError):
    def __init__(self, text, position, reason):
        super().__init__(f"{reason} at column {position + 1} of {text!r}")
        self.position = position


def parse_version(text):
    match = _VERSION.match(text)
    if match is None:
        raise ConstraintSyntaxError(text, 0, "expected MAJOR[.MINOR[.PATCH]]")
    return tuple(int(part or 0) for part in match.groups())


def parse_clause(clause, text, offset):
    stripped = clause.strip()
    if not stripped:
        raise ConstraintSyntaxError(text, offset, "empty clause")
    operator = next((op for op in _OPERATORS if stripped.startswith(op)), None)
    if operator is None:
        raise ConstraintSyntaxError(text, offset, "missing comparison operator")
    rest = stripped[len(operator):].strip()
    if not rest:
        raise ConstraintSyntaxError(text, offset + len(operator), "missing version")
    if operator in ("^", "~") and "," in text:
        raise ConstraintSyntaxError(text, offset, f"{operator} cannot be combined with other clauses")
    return operator, parse_version(rest)


def parse_constraint(text):
    if len(text) > 200:
        raise ConstraintSyntaxError(text, 200, "constraint too long")
    clauses, offset = [], 0
    for clause in text.split(","):
        clauses.append(parse_clause(clause, text, offset))
        offset += len(clause) + 1
    return clauses
