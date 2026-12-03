"""No external model downloads required; verifies the experimental API boundary."""
from __future__ import annotations

import os
import unittest
from unittest.mock import patch

import numpy as np
import torch
from fastapi.testclient import TestClient
from pydantic import ValidationError

import main


class DummyDecoder(torch.nn.Module):
    def forward(self, features, baseline):
        return torch.ones((features.shape[0], 1), dtype=torch.float32)


class CellGemmaTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        self.drug = {
            "model": main.MODEL_ID,
            "dataset": "tahoe",
            "control_cell_index": 0,
            "max_new_tokens": 50,
            "perturbation": {
                "type": "small_molecule",
                "target": "Panobinostat",
                "smiles": "Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1",
                "concentration_um": 0.5,
            },
        }

    def test_schema_rejects_identifiers_and_unsupported_modes(self):
        self.assertEqual(main.InferenceRequest.model_validate(self.drug).dataset, "tahoe")
        with self.assertRaises(ValidationError):
            main.InferenceRequest.model_validate({**self.drug, "patient_id": "private"})
        with self.assertRaises(ValidationError):
            main.InferenceRequest.model_validate({
                **self.drug, "perturbation": {**self.drug["perturbation"], "clinical_note": "private"}
            })
        with self.assertRaises(ValidationError):
            main.InferenceRequest.model_validate({
                **self.drug, "dataset": "k562"
            })
        with self.assertRaises(ValidationError):
            main.InferenceRequest.model_validate({
                **self.drug, "control_cell_index": -1
            })

    def test_api_never_calls_model_without_authorization(self):
        with patch.dict(os.environ, {"CELLGEMMA_INFERENCE_TOKEN": "test-secret", "CELLGEMMA_ALLOW_INFERENCE": "true"}):
            self.assertEqual(self.client.post("/predict", json=self.drug).status_code, 401)
            self.assertEqual(self.client.post("/predict", json=self.drug, headers={"Authorization": "Bearer wrong"}).status_code, 401)

    def test_public_endpoint_authenticates_before_parsing_and_limits_size(self):
        with patch.dict(os.environ, {"CELLGEMMA_INFERENCE_TOKEN": "test-secret", "CELLGEMMA_ALLOW_INFERENCE": "true"}):
            self.assertEqual(self.client.post("/predict", json={}).status_code, 401)
            oversized = self.client.post(
                "/predict", content=b"x" * 5000,
                headers={"Authorization": "Bearer test-secret", "Content-Type": "application/json"},
            )
            self.assertEqual(oversized.status_code, 413)

    def test_inference_flag_stays_disabled(self):
        with patch.dict(os.environ, {"CELLGEMMA_INFERENCE_TOKEN": "test-secret", "CELLGEMMA_ALLOW_INFERENCE": "false"}):
            response = self.client.post("/predict", json=self.drug, headers={"Authorization": "Bearer test-secret"})
            self.assertEqual(response.status_code, 503)

    def test_prompt_and_decoder_use_baseline(self):
        payload = main.InferenceRequest.model_validate(self.drug)
        genes = ["STAT1", "MYC", "ACTB"]
        control = np.array([1.0, 2.0, 4.0], dtype=np.float32)
        baseline = np.array([1.5, 2.5, 4.5], dtype=np.float32)
        prompt = main.build_prompt(payload, genes, control, baseline)
        self.assertIn("Drug SMILES:", prompt)
        self.assertIn("Mean Global prediction:", prompt)
        self.assertIn("Source: ACTB MYC STAT1", prompt)
        signed, changes = main.reconstruct("+STAT1 -MYC", genes, control, baseline, DummyDecoder())
        self.assertEqual(signed, ["+STAT1", "-MYC"])
        self.assertGreater(changes[0]["predicted_change"], 0)
        self.assertTrue(all(c["predicted_expression"] >= 0 for c in changes))

    def test_offload_fails_closed_on_unsupported_model_layout(self):
        with self.assertRaises(RuntimeError):
            main._route_ple_embedding_to_cpu(torch.nn.Linear(2, 2))

    def test_decoder_weights_follow_official_batchnorm_layout(self):
        decoder = main.ExpressionDecoder(11, [16, 8])
        state = decoder.state_dict()
        self.assertIn("bn0.weight", state)
        self.assertIn("mlp.0.weight", state)
        self.assertIn("mlp.1.weight", state)

    def test_preloading_cannot_run_without_explicit_feature_enablement(self):
        with patch.dict(os.environ, {"CELLGEMMA_ALLOW_INFERENCE": "false", "CELLGEMMA_PRELOAD": "true"}):
            with patch.object(main, "load_model", side_effect=AssertionError("model should remain disabled")):
                main.optional_preload()

    def test_health_does_not_download_weights(self):
        with patch.object(main, "load_model", side_effect=AssertionError("Weights should not load")):
            response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["model"], main.MODEL_ID)


if __name__ == "__main__":
    unittest.main()