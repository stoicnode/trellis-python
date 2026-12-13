"""Tag index for documents in the knowledge base."""


class UnknownDocument(LookupError):
    """The document has never been tagged."""


class UnknownTag(LookupError):
    """No document carries the tag."""


class TagNotPresent(LookupError):
    """The document does not carry the tag being removed."""


class TagIndex:
    """Tracks which tags each document carries and the reverse."""

    def __init__(self):
        self._by_document = {}
        self._by_tag = {}

    def add(self, document_id, tag):
        self._by_document.setdefault(document_id, set()).add(tag)
        self._by_tag.setdefault(tag, set()).add(document_id)

    def remove(self, document_id, tag):
        if document_id not in self._by_document:
            raise UnknownDocument(document_id)
        if tag not in self._by_document[document_id]:
            raise TagNotPresent(tag)
        self._by_document[document_id].discard(tag)
        self._by_tag[tag].discard(document_id)
        if not self._by_document[document_id]:
            del self._by_document[document_id]
        if not self._by_tag[tag]:
            del self._by_tag[tag]

    def tags_of(self, document_id):
        """Return the tags of a document."""
        if document_id not in self._by_document:
            raise UnknownDocument(document_id)
        return sorted(self._by_document[document_id])

    def documents_with(self, tag):
        """Return the ids of the documents carrying a tag."""
        if tag not in self._by_tag:
            raise UnknownTag(tag)
        return sorted(self._by_tag[tag])


def retag(index, document_id, new_tags):
    """Make the document carry exactly new_tags."""
    try:
        current = index.tags_of(document_id)
    except UnknownDocument:
        current = []
    for tag in current:
        if tag not in new_tags:
            index.remove(document_id, tag)
    for tag in new_tags:
        index.add(document_id, tag)


def related_documents(index, document_id):
    """Return ids of other documents sharing at least one tag."""
    try:
        tags = index.tags_of(document_id)
    except UnknownDocument:
        return []
    related = set()
    for tag in tags:
        try:
            related.update(index.documents_with(tag))
        except UnknownTag:
            continue
    related.discard(document_id)
    return sorted(related)


def tag_counts(index, tags):
    """Return a dict of tag -> number of documents for the sidebar."""
    counts = {}
    for tag in tags:
        try:
            counts[tag] = len(index.documents_with(tag))
        except UnknownTag:
            counts[tag] = 0
    return counts
