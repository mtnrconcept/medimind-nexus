import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from lab_discovery import analyse, choose_candidates, evidence, load_protocol
from lab_jobs import Queue
from lab_watch import Notebook, empty_feed, explore, review_changes
from lab_sources import Incompatible, load_study


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.protocol = load_protocol()
        self.panel = [
            {"gene": "A", "vehicle": 4, "low": 5, "high": 6},
            {"gene": "B", "vehicle": 4, "low": 3.4, "high": 3},
            {"gene": "C", "vehicle": 4, "low": 3, "high": 5},
            {"gene": "D", "vehicle": 4, "low": 4.2, "high": 6},
        ]

    def test_selection_uses_only_the_discovery_study(self):
        self.assertEqual([v["gene"] for v in choose_candidates(self.panel, self.protocol)], ["A", "B"])

    def test_adjusted_p_size_and_direction_are_separate(self):
        p = self.protocol
        self.assertEqual(evidence(1, {"lfc": -1, "padj": 0.01}, p), "opposite")
        self.assertEqual(evidence(1, {"lfc": 0.1, "padj": 0.00001}, p), "inconclusive")
        self.assertEqual(evidence(1, {"lfc": 1, "padj": None}, p), "missing")
        self.assertEqual(evidence(-1, {"lfc": -1, "padj": 0.05}, p), "supported")

    def test_different_dose_and_48h_cannot_count_as_exact_replication(self):
        s = {"series":"GSE2","pmid":"2","lab":"B","dose_um":10,"samples":["GSM2"],
             "24":{"A":{"lfc":2,"padj":0.01},"B":{"lfc":1,"padj":0.02}},
             "48":{"A":{"lfc":1,"padj":0.01}}}
        v = analyse(self.panel, [s, s], self.protocol)
        self.assertEqual(len(v), 2)
        self.assertEqual(v[0]["level"], "cross_dose")
        self.assertEqual(len(v[0]["studies"]), 1)
        self.assertEqual(v[0]["studies"][0]["followup_48h"], "supported")
        self.assertEqual(v[1]["level"], "opposite")

    def test_independent_evidence_cannot_be_created_by_duplicates(self):
        def study(series, pmid, lab, sample, lfc):
            return dict(series=series, pmid=pmid, lab=lab, samples=[sample], dose_um=5,
                        **{"24":{"A":{"lfc":lfc,"padj":0.01}}})
        first=study("GSE2","11","Lab A","GSM1",2)
        duplicate=study("GSE3","11","Lab A","GSM2",2)
        second=study("GSE4","12","Lab B","GSM3",2)
        third=study("GSE5","13","Lab C","GSM4",-2)
        self.assertEqual(analyse(self.panel,[first,duplicate],self.protocol)[0]["level"],"one_exact")
        self.assertEqual(analyse(self.panel,[first,second],self.protocol)[0]["level"],"replicated")
        self.assertEqual(analyse(self.panel,[first,second,third],self.protocol)[0]["level"],"mixed")

    def test_alerts_follow_changes_in_evidence_and_withdraw_a_contradicted_signal(self):
        def previous(level):
            return [{"gene":"A", "level":level}]
        self.assertEqual(list(review_changes([], previous("cross_dose"))),[])
        self.assertEqual(list(review_changes(previous("replicated"), previous("replicated"))),[])
        self.assertEqual(list(review_changes(previous("one_exact"), previous("replicated"))),[("A","one_exact","replicated")])
        self.assertEqual(list(review_changes(previous("replicated"), previous("mixed"))),[("A","replicated","mixed")])


class NotebookTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.book = Notebook(Queue(Path(temp.name)))

    @patch("lab_watch.publications", return_value={"count":0,"items":[]})
    @patch("lab_watch.geo_search", return_value={"count":0,"series":[]})
    def test_scheduling_pause_restart_repeat_and_no_fabricated_novelty(self, geo, papers):
        self.assertFalse(self.book.tick(1000))
        self.book.enable(True)
        self.book.tick(1000)
        first = self.book.read()
        self.assertEqual(first["result"]["counts"]["replicated"], 0)
        self.assertEqual(first["snapshots"], 1)
        other = Notebook(self.book.queue)
        self.assertTrue(other.read()["enabled"])
        other.tick(1600)
        self.assertEqual(other.read()["snapshots"],1)
        self.assertEqual(geo.call_count,1)
        self.assertEqual(papers.call_count,1)
        other.enable(False)
        self.assertFalse(self.book.tick(100000))

    @patch("lab_watch.publications", side_effect=OSError("test"))
    @patch("lab_watch.geo_search", side_effect=OSError("test"))
    def test_offline_still_analyzes_pinned_sources_and_records_the_outage(self, *_):
        self.book.enable(True)
        self.book.tick(2000)
        res = self.book.read()
        self.assertEqual(set(res["watch"]["errors"]),{"geo","literature"})
        self.assertEqual(res["result"]["panel"],128)
        self.assertEqual(len(res["result"]["studies"]),1)
        self.assertFalse(res["watch"]["literature"])

    def test_a_second_worker_or_a_pause_cannot_overwrite_the_journal(self):
        self.book.enable(True)
        def pause(feed, *args):
            self.assertFalse(Notebook(self.book.queue).tick(2001))
            self.book.enable(False)
        with patch("lab_watch.explore",side_effect=pause):
            self.book.tick(2000)
        self.assertFalse(self.book.read()["enabled"])
        self.assertEqual(self.book.read()["snapshots"],0)

    def test_changed_external_download_is_never_treated_as_replication(self):
        with self.assertRaisesRegex(Incompatible,"source_revision_changed"):
            load_study("GSE282762", {"1"}, load_protocol(), lambda url,limit:b"bad")

    @patch("lab_watch.publications", return_value={"count":0,"items":[]})
    @patch("lab_watch.load_study", side_effect=OSError("temporarily offline"))
    @patch("lab_watch.geo_search", return_value={"count":3,"series":["GSE1000","GSE2000","GSE3000"]})
    def test_temporarily_unavailable_series_do_not_block_followup_on_others(self, *_):
        f=explore(empty_feed(), [], load_protocol(), {"A"}, 3000)
        self.assertEqual(f["pending"],["GSE3000","GSE1000","GSE2000"])
        self.assertFalse(f["examined"])
