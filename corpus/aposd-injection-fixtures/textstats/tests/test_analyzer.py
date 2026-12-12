import unittest

from textstats.analyzer import Analyzer, Document

TEXT = "The cat sat. The cat ran! A dog barked? The end."


class AnalyzerTests(unittest.TestCase):
    def setUp(self):
        self.doc = Document(TEXT)
        self.analyzer = Analyzer(stop_words=("the", "a"))

    def test_counts_skip_stop_words(self):
        counts = self.analyzer.counts(self.doc)
        self.assertNotIn("the", counts)
        self.assertEqual(counts["cat"], 2)
        self.assertEqual(self.analyzer.counts(self.doc, include_stop=True)["the"], 3)

    def test_top_is_ranked(self):
        self.assertEqual(self.analyzer.top(self.doc, n=1), ["cat"])

    def test_sentences_and_summary(self):
        self.assertEqual(len(self.analyzer.sentences(self.doc)), 4)
        self.assertEqual(self.analyzer.summary(self.doc)["words"], 11)

    def test_length_helpers(self):
        self.assertEqual(self.analyzer.longest(self.doc), "barked")
        self.assertIsNone(self.analyzer.longest(Document("hi"), minimum=5))
        self.assertEqual(self.analyzer.average_length(Document("")), 0.0)


if __name__ == "__main__":
    unittest.main()
