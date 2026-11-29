"""Synthetic HTTP regression tests. Both OpenAI and PubMed are replaced locally."""
import io
import json
import os
import unittest
from contextlib import redirect_stdout
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import research
from app.services import ai_client


REPORT = {
    "summary": "Résultat synthétique",
    "pathologies": [],
    "differentialDiagnosis": "Données insuffisantes.",
    "redFlags": [],
    "recommendedTests": [],
}
PRIVATE_MARKER = "synthetic-private-text"


class ResearchResponseTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(research.router, prefix="/research")
        self.client = TestClient(app)
        self.calls = []
        self.status = 200
        self.raw = None
        self.pubmed = AsyncMock(return_value=[])
        self.enterContext(patch.object(research, "search_pubmed", self.pubmed))
        self.enterContext(patch.dict(os.environ, {"OPENAI_API_KEY": "synthetic"}, clear=True))
        make_client = httpx.AsyncClient
        def mock_client(**options):
            return make_client(transport=httpx.MockTransport(self.provider), **options)

        self.enterContext(patch.object(ai_client.httpx, "AsyncClient", side_effect=mock_client))
        self.logs = self.enterContext(redirect_stdout(io.StringIO()))

    def provider(self, request):
        self.calls.append(json.loads(request.content))
        if self.raw is not None:
            return httpx.Response(self.status, text=self.raw)
        return httpx.Response(self.status, json=self.reply)

    def run_report(self, payload, expected):
        self.reply = payload
        before = len(self.calls)
        response = self.client.post("/research/deep", json={"symptomNames": [PRIVATE_MARKER]})
        self.assertEqual(response.status_code, expected)
        self.assertEqual(len(self.calls), before + 1)
        self.assertNotIn(PRIVATE_MARKER, response.text)
        self.assertNotIn(PRIVATE_MARKER, self.logs.getvalue())
        return response.json()

    def test_completed_report_and_model_contract(self):
        content = json.dumps({**REPORT, "webSourcesCount": 42})
        for text in (content, f"```json\n{content}\n```"):
            with self.subTest(text=text):
                result = self.run_report({"status": "completed", "output": [
                    {"type": "message", "role": "assistant", "status": "completed",
                     "content": [{"type": "output_text", "text": text}]}]}, 200)
                self.assertEqual(result["result"], {**REPORT, "webSourcesCount": 0})
                self.assertEqual(result["context"], {"symptomsAnalyzed": 1, "pubmedSources": 0})
                self.assertEqual(self.calls[-1]["model"], "gpt-5.5")
                self.assertEqual(self.calls[-1]["reasoning"], {"effort": "xhigh"})
                self.assertEqual(self.calls[-1]["max_output_tokens"], 4096)

    def test_nonempty_report_preserves_nested_evidence_and_uncertainty(self):
        source = {"title": "Synthetic source", "url": "https://example.test/reference"}
        self.pubmed.return_value = [research.WebSource(**source)]
        finding = {"name": "Finding A", "confidence": "low", "matchedSymptoms": ["S1"],
                   "description": "Uncertain in this synthetic example.", "sources": [source]}
        content = {**REPORT, "pathologies": [finding], "redFlags": ["Synthetic flag"]}
        result = self.run_report({"status": "completed", "output_text": json.dumps(content)}, 200)
        self.assertEqual(result["result"], {**content, "webSourcesCount": 1})

    def test_terminal_status_is_required_even_for_valid_looking_json(self):
        for state in ("incomplete", "failed", "cancelled", "queued", "in_progress", None):
            with self.subTest(state=state):
                data = {"output_text": json.dumps(REPORT)}
                if state:
                    data["status"] = state
                if state == "incomplete":
                    data["incomplete_details"] = {"reason": "max_output_tokens"}
                self.run_report(data, 502)

    def test_partial_message_refusal_and_non_message_text_are_not_reports(self):
        messages = [
            {"type": "message", "role": "assistant", "status": "incomplete",
             "content": [{"type": "output_text", "text": json.dumps(REPORT)}]},
            {"type": "message", "role": "assistant", "status": "completed", "content": [
                {"type": "refusal", "refusal": PRIVATE_MARKER},
                {"type": "output_text", "text": json.dumps(REPORT)}]},
            {"type": "reasoning", "content": [{"type": "reasoning_text", "text": json.dumps(REPORT)}]},
        ]
        for item in messages:
            with self.subTest(item=item["type"]):
                self.run_report({"status": "completed", "output": [item]}, 502)

    def test_rejects_omissions_wrong_types_and_malformed_json(self):
        cases = [json.dumps({k: v for k, v in REPORT.items() if k != name})
                 for name in REPORT]
        cases += [json.dumps({**REPORT, "redFlags": "none"}),
                  json.dumps({**REPORT, "pathologies": [{"name": "A"}]}),
                  json.dumps({**REPORT, "summary": "  "}),
                  json.dumps(REPORT) + " " + json.dumps(REPORT),
                  '{"summary": "' + PRIVATE_MARKER, "[]", ""]
        for content in cases:
            with self.subTest(content=content):
                self.run_report({"status": "completed", "output_text": content}, 502)

    def test_provider_error_body_is_private(self):
        self.status = 429
        self.run_report({"error": {"message": PRIVATE_MARKER}}, 502)
        self.status = 200
        self.run_report({"status": "completed", "error": {"message": PRIVATE_MARKER},
                         "output_text": json.dumps(REPORT)}, 502)
        self.raw = PRIVATE_MARKER
        self.run_report({}, 502)

    def test_evaluation_record_counts_invalid_results_and_missing_usage(self):
        usage = {"input_tokens": 180, "output_tokens": 40,
                 "input_tokens_details": {"cached_tokens": 65, "cache_write_tokens": 0},
                 "output_tokens_details": {"reasoning_tokens": 12}}
        for state, content, expected, decision in [
            ("completed", json.dumps(REPORT), 200, "schema_valid"),
            ("completed", "{}", 502, "invalid_report"),
            ("incomplete", json.dumps(REPORT), 502, "incomplete"),
        ]:
            with self.subTest(state=state, decision=decision):
                self.run_report({"status": state, "output_text": content, "usage": usage}, expected)
                record = json.loads(self.logs.getvalue().splitlines()[-1])
                self.assertEqual((record["tool"], record["outcome"]), ("research/deep", decision))
                self.assertEqual((record["input_tokens"], record["output_tokens"]), (180, 40))
                self.assertEqual(record["cached_tokens"], 65)
                self.assertEqual(record["model"], self.calls[-1]["model"])
                self.assertGreaterEqual(record["provider_ms"], 0)
        self.run_report({"status": "completed", "output_text": json.dumps(REPORT)}, 200)
        record = json.loads(self.logs.getvalue().splitlines()[-1])
        self.assertIsNone(record["input_tokens"])
        self.assertIsNone(record["output_tokens"])

    def test_empty_symptoms_make_no_external_call(self):
        response = self.client.post("/research/deep", json={"symptomNames": []})
        self.assertEqual(response.status_code, 400)
        self.pubmed.assert_not_awaited()
        self.assertEqual(self.calls, [])
