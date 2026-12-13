"""Search access for the storefront."""

import logging
import time

logger = logging.getLogger(__name__)


class CatalogSearch:
    """Runs storefront queries against the search cluster.

    ``client`` is a connected cluster client. ``clock`` returns seconds as
    a float and is replaceable in tests.
    """

    def __init__(self, client, clock=time.perf_counter):
        self._client = client
        self._clock = clock

    def search(self, index, query, filters=None, sort=None, offset=0, limit=20):
        if filters is None:
            filters = {}
        if sort is None:
            sort = []
        request = {"index": index, "query": query, "filters": filters, "sort": sort,
                   "offset": offset, "limit": limit}
        logger.debug("search request: %r", request)
        started = self._clock()
        response = self._client.search(**request)
        elapsed = self._clock() - started
        logger.info("search on %s took %.3fs", index, elapsed)
        return response

    def suggest(self, index, prefix, field="title", limit=5):
        """Return completions for a prefix typed into the search box."""
        request = {"index": index, "prefix": prefix, "field": field, "limit": limit}
        logger.debug("suggest request: %r", request)
        started = self._clock()
        response = self._client.suggest(**request)
        elapsed = self._clock() - started
        logger.info("suggest on %s took %.3fs", index, elapsed)
        return response

    def get_document(self, index, document_id, fields=None):
        if fields is None:
            fields = []
        request = {"index": index, "document_id": document_id, "fields": fields}
        logger.debug("get_document request: %r", request)
        started = self._clock()
        response = self._client.get_document(**request)
        elapsed = self._clock() - started
        logger.info("get_document on %s took %.3fs", index, elapsed)
        return response

    def index_document(self, index, document_id, document, refresh=None):
        """Add or replace one document."""
        if refresh is None:
            refresh = False
        request = {"index": index, "document_id": document_id, "document": document,
                   "refresh": refresh}
        logger.debug("index_document request: %s/%s", index, document_id)
        started = self._clock()
        response = self._client.index_document(**request)
        elapsed = self._clock() - started
        logger.info("index_document on %s took %.3fs", index, elapsed)
        return response

    def delete_document(self, index, document_id, refresh=None):
        if refresh is None:
            refresh = False
        request = {"index": index, "document_id": document_id, "refresh": refresh}
        logger.debug("delete_document request: %r", request)
        started = self._clock()
        response = self._client.delete_document(**request)
        elapsed = self._clock() - started
        logger.info("delete_document on %s took %.3fs", index, elapsed)
        return response
