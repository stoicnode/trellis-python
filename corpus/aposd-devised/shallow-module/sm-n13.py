"""HTTP endpoint for a single knowledge-base article."""

from webkit.views import View


class ArticleView(View):
    """Serves ``/articles/<slug>``; webkit dispatches on the HTTP verb."""

    def __init__(self, articles):
        self._articles = articles

    def get(self, request, slug):
        return self._articles.find(slug)

    def head(self, request, slug):
        return self._articles.find(slug)

    def put(self, request, slug):
        return self._articles.store(slug, request.json())

    def delete(self, request, slug):
        return self._articles.discard(slug)
