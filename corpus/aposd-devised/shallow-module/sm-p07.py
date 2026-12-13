"""Reader for the legacy ``name = value`` property files."""


class KeyValueLineParser:
    """Examines one line of a property file at a time."""

    def __init__(self, separator="=", comment_prefix="#", strip_whitespace=True):
        self.separator = separator
        self.comment_prefix = comment_prefix
        self.strip_whitespace = strip_whitespace
        self.line = ""

    def _trim(self, text):
        return text.strip() if self.strip_whitespace else text

    def set_line(self, line):
        """Load the next line."""
        self.line = line.rstrip("\r\n")

    def is_blank(self):
        """Return True if the current line holds only whitespace."""
        return not self.line.strip()

    def is_comment(self):
        """Return True if the current line is a comment."""
        return self.line.lstrip().startswith(self.comment_prefix)

    def has_separator(self):
        """Return True if the current line contains the separator."""
        return self.separator in self.line

    def separator_index(self):
        """Return the position of the first separator."""
        index = self.line.find(self.separator)
        if index < 0:
            raise ValueError("line has no separator: %r" % self.line)
        return index

    def key(self):
        """Return the text before the separator."""
        return self._trim(self.line[: self.separator_index()])

    def value(self):
        """Return the text after the separator."""
        return self._trim(self.line[self.separator_index() + len(self.separator):])
