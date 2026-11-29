import math
import unittest
from unittest.mock import patch

import numpy as np
from fastapi import HTTPException


from app.routers.embeddings import SimilarityInput, batch_similarity, compute_similarity


class FakeEmbeddingModel:
    vectors = {
        "query": [1.0, 0.0],
        "aligned": [1.0, 0.0],
        "large-but-less-aligned": [10.0, 10.0],
        "aligned-copy": [1.0, 0.0],
        "zero": [0.0, 0.0],
    }

    def encode(self, texts, convert_to_numpy=True):
        assert convert_to_numpy
        return np.asarray([self.vectors[text] for text in texts], dtype=float)


class EmbeddingSimilarityTests(unittest.IsolatedAsyncioTestCase):
    async def test_batch_and_single_routes_rank_by_the_same_cosine_score(self):
        model = FakeEmbeddingModel()
        candidates = ["aligned", "large-but-less-aligned"]
        with patch("app.routers.embeddings.get_model", return_value=model):
            single = await compute_similarity(SimilarityInput(query="query", candidates=candidates, top_k=2))
            batch = await batch_similarity(["query"], candidates, top_k=2)
        self.assertEqual([item.text for item in single.results], candidates)
        self.assertEqual([item["text"] for item in batch[0]["matches"]], candidates)
        self.assertAlmostEqual(batch[0]["matches"][0]["score"], 1.0)
        self.assertTrue(all(-1.0 <= item["score"] <= 1.0 for item in batch[0]["matches"]))
        self.assertEqual([item["index"] for item in batch[0]["matches"]], [0, 1])

    async def test_zero_vectors_are_finite_and_do_not_outrank_a_real_match(self):
        model = FakeEmbeddingModel()
        with patch("app.routers.embeddings.get_model", return_value=model):
            result = await batch_similarity(["query"], ["zero", "aligned"], top_k=2)
        matches = result[0]["matches"]
        self.assertEqual([item["text"] for item in matches], ["aligned", "zero"])
        self.assertTrue(all(math.isfinite(item["score"]) for item in matches))
        self.assertEqual(matches[1]["score"], 0.0)

    async def test_invalid_batch_inputs_fail_before_loading_the_model(self):
        for queries, candidates, top_k in [([], ["aligned"], 1), (["query"], [], 1), ([""], ["aligned"], 1), (["query"], ["aligned"], 0)]:
            with self.assertRaises(HTTPException) as raised:
                await batch_similarity(queries, candidates, top_k)
            self.assertEqual(raised.exception.status_code, 400)

    async def test_equal_scores_keep_input_order(self):
        model = FakeEmbeddingModel()
        candidates = ["aligned-copy", "aligned"]
        with patch("app.routers.embeddings.get_model", return_value=model):
            result = await batch_similarity(["query"], candidates, top_k=2)
        self.assertEqual([item["text"] for item in result[0]["matches"]], candidates)

    async def test_invalid_model_vectors_are_reported_as_upstream_failures(self):
        class InvalidModel:
            def encode(self, texts, convert_to_numpy=True):
                if texts == ["query"]:
                    return np.asarray([[1.0, 0.0]])
                return np.asarray([[1.0, 0.0, 0.0] for _ in texts])

        with patch("app.routers.embeddings.get_model", return_value=InvalidModel()):
            with self.assertRaises(HTTPException) as raised:
                await batch_similarity(["query"], ["aligned"], top_k=1)
        self.assertEqual(raised.exception.status_code, 502)
        self.assertIn("dimensions", raised.exception.detail)

        class NonNumericModel:
            def encode(self, texts, convert_to_numpy=True):
                return [["not-a-number"] for _ in texts]

        with patch("app.routers.embeddings.get_model", return_value=NonNumericModel()):
            with self.assertRaises(HTTPException) as raised:
                await batch_similarity(["query"], ["aligned"], top_k=1)
        self.assertEqual(raised.exception.status_code, 502)
        self.assertIn("values", raised.exception.detail)


if __name__ == "__main__":
    unittest.main()
