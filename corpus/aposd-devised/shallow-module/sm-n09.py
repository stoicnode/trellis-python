"""Builds parameterised SELECT statements for the reporting screens."""

import re

_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$")
_OPERATORS = {"=", "!=", "<", "<=", ">", ">=", "LIKE"}


def _name(identifier):
    if not _IDENTIFIER.match(identifier):
        raise ValueError("not a valid column or table name: %r" % identifier)
    return identifier


class SelectQuery:
    """A SELECT statement under construction.

    Every method returns the query itself, so calls can be chained; values
    are always sent as bound parameters.
    """

    def __init__(self, table):
        self._table = _name(table)
        self._columns = []
        self._joins = []
        self._conditions = []
        self._parameters = []
        self._groups = []
        self._orderings = []
        self._limit = None
        self._offset = 0

    def columns(self, *names):
        """Select the named columns instead of ``*``."""
        for name in names:
            if _name(name) not in self._columns:
                self._columns.append(name)
        return self

    def join(self, table, left, right, outer=False):
        """Join another table where column left equals column right."""
        keyword = "LEFT JOIN" if outer else "JOIN"
        self._joins.append("%s %s ON %s = %s" % (keyword, _name(table), _name(left), _name(right)))
        return self

    def where(self, column, operator, value):
        """Keep rows where the column compares to value; None means NULL."""
        if operator not in _OPERATORS:
            raise ValueError("unsupported operator: %r" % operator)
        if value is None:
            if operator not in ("=", "!="):
                raise ValueError("NULL can only be compared with = or !=")
            test = "IS NULL" if operator == "=" else "IS NOT NULL"
            self._conditions.append("%s %s" % (_name(column), test))
        else:
            self._conditions.append("%s %s ?" % (_name(column), operator))
            self._parameters.append(value)
        return self

    def where_in(self, column, values):
        """Keep rows whose column is one of values."""
        values = list(dict.fromkeys(values))
        if not values:
            self._conditions.append("1 = 0")
        else:
            marks = ", ".join("?" for _ in values)
            self._conditions.append("%s IN (%s)" % (_name(column), marks))
            self._parameters.extend(values)
        return self

    def where_between(self, column, low, high):
        """Keep rows whose column lies in the inclusive range."""
        if low > high:
            low, high = high, low
        self._conditions.append("%s BETWEEN ? AND ?" % _name(column))
        self._parameters.extend([low, high])
        return self

    def group_by(self, *names):
        """Group rows by the named columns."""
        self._groups.extend(_name(name) for name in names if name not in self._groups)
        return self

    def order_by(self, column, descending=False):
        """Sort by a column; later calls break ties of earlier ones."""
        self._orderings.append("%s %s" % (_name(column), "DESC" if descending else "ASC"))
        return self

    def page(self, number, size=50):
        """Restrict the result to one page, counting pages from 1."""
        size = max(1, min(int(size), 500))
        self._limit = size
        self._offset = (max(1, int(number)) - 1) * size
        return self

    def build(self):
        """Return ``(sql, parameters)`` ready for ``cursor.execute``."""
        parts = ["SELECT %s FROM %s" % (", ".join(self._columns) or "*", self._table)]
        parts.extend(self._joins)
        if self._conditions:
            parts.append("WHERE " + " AND ".join(self._conditions))
        if self._groups:
            parts.append("GROUP BY " + ", ".join(self._groups))
        if self._orderings:
            parts.append("ORDER BY " + ", ".join(self._orderings))
        parameters = list(self._parameters)
        if self._limit is not None:
            parts.append("LIMIT ? OFFSET ?")
            parameters.extend([self._limit, self._offset])
        return " ".join(parts), parameters
