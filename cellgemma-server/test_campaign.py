import concurrent.futures
import json
import os
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import lab_api
from lab_assay import metrics, reference, score
from lab_jobs import Queue, Worker
from lab_runtime import LabError


def gpu():
    return {"enabled": True, "loaded": True, "gpu_available": True, "revision": reference()["model_revision"]}


class CampaignTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.queue = Queue(Path(self.temp.name))
        self.id = str(uuid.uuid4())

    def start(self, profile="screen"):
        return self.queue.create(self.id, profile, 10)

    def test_concurrent_idempotent_submit_and_archive(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(list(pool.map(lambda _: self.start(), range(4))), [self.id]*4)
        with self.assertRaisesRegex(LabError, "request_id_conflict"):
            self.start("repeat")
        with self.assertRaisesRegex(LabError, "campaign_active"):
            self.queue.create(str(uuid.uuid4()), "screen", 10)
        self.assertEqual(self.queue.cancel(self.id)["status"], "stopped")
        self.assertIsNone(self.queue.claim())
        self.assertEqual(json.loads((self.queue.directory / (self.id + ".json")).read_text())["stop_reason"], "cancelled")
        self.assertEqual(Queue(Path(self.temp.name)).get(self.id)["trials"][0]["status"], "skipped")

    def test_technical_failure_never_becomes_a_success_or_an_automatic_replay(self):
        self.start()
        def timeout(*args): raise LabError("runtime_unreachable")
        Worker(self.queue, gpu, timeout).once()
        r = self.queue.get(self.id)
        self.assertEqual([r["status"], r["stop_reason"]], ["failed", "runtime_unreachable"])
        self.assertEqual([t["attempts"] for t in r["trials"]], [1,0])
        self.assertNotIn("comparison", r["trials"][0])
        self.assertIsNone(self.queue.claim())

    def test_busy_budget_and_revision_check(self):
        self.start()
        def busy(*args): raise LabError("gpu_busy")
        w = Worker(self.queue, gpu, busy)
        with patch.object(w.closing, "wait", return_value=False): w.once()
        self.assertEqual(self.queue.get(self.id)["trials"][0]["attempts"], 2)
        self.id = str(uuid.uuid4())
        self.start()
        Worker(self.queue, lambda:{**gpu(),"revision":"different"}, busy).once()
        r = self.queue.get(self.id)
        self.assertEqual(r["stop_reason"],"revision_mismatch")
        self.assertEqual(sum(t["attempts"] for t in r["trials"]),0)

    def test_cancel_after_first_inflight_result_and_expiry_after_interruption(self):
        self.start()
        def cancel(*args):
            self.queue.cancel(self.id)
            return {"comparison":{"panel":[{"gene":"G1","predicted_change":1.0}]}}
        Worker(self.queue,gpu,cancel).once()
        r = self.queue.get(self.id)
        self.assertEqual([t["status"] for t in r["trials"]], ["completed","skipped"])
        self.assertEqual(r["stop_reason"], "cancelled")
        self.id = str(uuid.uuid4())
        self.start()
        self.queue.claim()
        with self.queue.db() as db:
            db.execute("UPDATE campaigns SET deadline=0 WHERE id=?", (self.id,))
        self.assertEqual(self.queue.get(self.id)["stop_reason"],"worker_interrupted_or_expired")
        self.assertIsNone(self.queue.claim())

    def test_complete_profiles_report_repeatability_and_real_reference_denominators(self):
        self.start("repeat")
        def infer(trial, *_):
            values = {r["gene"]: {"predicted_change":(r["low"]-r["vehicle"]),"mean_change":0} for r in reference()["observations"]}
            return {"comparison":score(values, trial["input"]["perturbation"]["concentration_um"])}
        Worker(self.queue,gpu,infer).once()
        r = self.queue.get(self.id)
        self.assertEqual(r["status"], "completed")
        self.assertEqual(len(r["repeatability"]),2)
        low = r["trials"][0]["comparison"]["metrics"]
        self.assertEqual(low["cellgemma"], {"genes":128,"eligible_direction":62,"same_direction":62,"spearman":1.0})
        self.assertEqual(low["training_mean"]["same_direction"],0)
        self.assertIsNone(low["training_mean"]["spearman"])
        self.assertEqual(metrics([1,1,2,3],[3,3,2,0])["spearman"], -1.0)

    def test_api_rejects_untrusted_fields_and_authenticates_before_parsing(self):
        client = TestClient(lab_api.app)
        auth = {"Authorization":"Bearer unit"}
        with patch.dict(os.environ, {"CELLGEMMA_INFERENCE_TOKEN":"unit"}), patch.object(lab_api,"queue",self.queue):
            self.assertEqual(client.post("/lab",content=b"x"*4000).status_code,401)
            self.assertEqual(client.post("/lab",headers=auth,content=b"x"*4000).status_code,413)
            for extra in ({"url":"https://example.org"},{"patient_id":"x"},{"target":"custom"},{'minutes':True}):
                body = {"action":"start","profile":"screen","minutes":10,"id":self.id,**extra}
                self.assertEqual(client.post("/lab",headers=auth,json=body).status_code,400)
            self.assertEqual(client.post("/lab",headers=auth,json={"action":"report","id":self.id}).status_code,404)
            self.assertEqual(self.queue.list(),[])
