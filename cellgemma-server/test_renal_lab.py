import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from renal_lab import REVIEWED_ABSTRACTS, STUDIES, assess, refresh, read_report


def record(pmid, retracted=False):
    return {"id": pmid, "source": "MED", "abstract_hash": REVIEWED_ABSTRACTS[pmid], "title": "Public trial", "isRetracted": "Y" if retracted else "N"}


class RenalTests(unittest.TestCase):
    def test_population_endpoints_and_non_significance(self):
        rows = assess({p:record(p) for p in STUDIES}, {})
        mixed = next(r for r in rows if r["id"] == "tac-mmf")
        self.assertEqual(mixed["interpretation"], "résultats à confronter")
        self.assertEqual(len(mixed["studies"]), 2)
        self.assertNotEqual(mixed["studies"][0]["endpoint"], mixed["studies"][1]["endpoint"])
        self.assertEqual(len(rows), 3)

    def test_retracted_or_missing_study_is_not_support(self):
        rows = assess({"40354041":record("40354041", True)}, {})
        self.assertTrue(all(not r["studies"] for r in rows))
        self.assertTrue(all(r["interpretation"] == "preuve à vérifier" for r in rows))

    def test_changed_abstract_requires_review(self):
        source={**record("40354041"),"abstract_hash":"changed"}
        self.assertFalse(any(q["studies"] for q in assess({"40354041":source},{})))

    def test_cache_and_retry_preserve_previous_observations(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            def source(kind, value):
                return [record(p) for p in STUDIES] if kind == "anchors" else []
            with patch("renal_lab.retrieve", side_effect=source) as net:
                refresh(directory, now=10000)
                n = net.call_count
                refresh(directory, now=10010)
                self.assertEqual(n, net.call_count)
            with patch("renal_lab.retrieve", side_effect=OSError):
                refresh(directory, now=10000 + 90000)
            report = read_report(directory)
            self.assertTrue(report["errors"])
            self.assertTrue(any(r["studies"] for r in report["questions"]))
            self.assertTrue(any(s["stale"] for s in report["sources"]))

class AgentTests(unittest.TestCase):
    def test_paper_must_belong_to_comparison_and_come_from_the_evidence(self):
        from discovery_review import validate
        with self.assertRaises(ValueError):
            validate("rtx-tac|safety|42704437", {"42704437"})
        with self.assertRaises(ValueError):
            validate("tac-mmf|safety|42704437", set())
        self.assertEqual(validate("tac-mmf|safety|42704437", {"42704437"})["focus"], 1)

    def test_agent_proposal_selects_a_followup_search(self):
        import json
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            def source(kind, value):
                return [record(p) for p in STUDIES] if kind == "anchors" else []
            with patch("renal_lab.retrieve", side_effect=source) as net:
                refresh(directory, now=10000)
                (directory/"next-research.json").write_text(json.dumps({
                    "topic":"rtx-tac","pmid":"29913001","focus":2,"reviewed_at":11000,"fingerprint":"a"*64}))
                report=refresh(directory,now=14000)
                self.assertEqual(report["last_agent_decision"], "a"*64)
                self.assertIn(unittest.mock.call("search","rtx-tac/2"),net.call_args_list)
