from html import escape


class SafeHtml:
    """Builds an HTML fragment in which every piece of user text is escaped."""

    def __init__(self):
        self._parts: list[str] = []

    def text(self, value: str) -> "SafeHtml":
        self._parts.append(escape(value, quote=False))
        return self

    def tag(self, name: str, value: str, css_class: str = "") -> "SafeHtml":
        self._parts.append(f'<{name} class="{escape(css_class)}">{escape(value, quote=False)}</{name}>')
        return self

    def link(self, href: str, label: str) -> "SafeHtml":
        self._parts.append(f'<a href="{escape(href)}" rel="noopener">{escape(label, quote=False)}</a>')
        return self

    def render(self) -> str:
        return "".join(self._parts)


def comment_html(author, body):
    return SafeHtml().tag("strong", author).text(": ").text(body).render()
