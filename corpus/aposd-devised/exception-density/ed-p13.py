"""Search requests accepted by the catalogue API."""

from dataclasses import dataclass, field
from typing import List, Optional

MAX_PAGE_SIZE = 100
SORT_KEYS = ("relevance", "price", "newest")


@dataclass
class SearchRequest:
    query: str
    page: int = 1
    page_size: int = 20
    sort: str = "relevance"
    tags: List[str] = field(default_factory=list)
    min_price: Optional[float] = None
    max_price: Optional[float] = None


def validate(request: SearchRequest) -> SearchRequest:
    """Check a search request before it is sent to the index."""
    if request.query != request.query.strip():
        raise ValueError("query must not have leading or trailing spaces")
    if not request.query:
        raise ValueError("query must not be empty")
    if request.query != request.query.lower():
        raise ValueError("query must be lower case")
    if request.page < 1:
        raise ValueError("page must be at least 1")
    if request.page_size < 1:
        raise ValueError("page_size must be at least 1")
    if request.page_size > MAX_PAGE_SIZE:
        raise ValueError("page_size must be at most %d" % MAX_PAGE_SIZE)
    if request.sort not in SORT_KEYS:
        raise ValueError("sort must be one of %s" % ", ".join(SORT_KEYS))
    if len(set(request.tags)) != len(request.tags):
        raise ValueError("tags must not contain duplicates")
    if request.tags != sorted(request.tags):
        raise ValueError("tags must be sorted")
    if request.min_price is not None and request.min_price < 0:
        raise ValueError("min_price must not be negative")
    if (request.min_price is not None and request.max_price is not None
            and request.min_price > request.max_price):
        raise ValueError("min_price must not exceed max_price")
    return request
