"""Durable single-GPU campaign queue. A failed or interrupted call is never replayed implicitly."""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import threading
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from lab_assay import BENCHMARK, plan, reference_info, repeatability
from lab_runtime import LabError, health, run_trial, versions

ACTIVE = ("queued", "running")
END_STATES = {"completed", "stopped", "failed"}
PROFILES = {"screen", "repeat"}
MAX_WALL_MINUTES = 20
CALL_TIMEOUT = 115


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def json_text(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def digest_code():
    code = hashlib.sha256()
    for name in ("main.py", "lab_api.py", "lab_assay.py", "lab_jobs.py", "lab_runtime.py"):
        code.update(name.encode() + b"\x00" + BENCHMARK.parents[1].joinpath(name).read_bytes().replace(b"\r\n", b"\n"))
    return code.hexdigest()


class Queue:
    def __init__(self, directory):
        self.directory = Path(directory)

    @contextmanager
    def db(self):
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        db = sqlite3.connect(self.directory / "campaigns.sqlite3", timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("""CREATE TABLE IF NOT EXISTS campaigns
                    (id TEXT PRIMARY KEY, profile TEXT, minutes INTEGER, state TEXT NOT NULL,
                     created REAL, deadline REAL, cancel INTEGER DEFAULT 0, report TEXT NOT NULL)""")
                yield db
        finally:
            db.close()

    def _expire(self, db, now):
        # An ambiguous in-flight GPU call may finish after a client timeout.
        # Archive abandoned work; never claim it for a second execution.
        rows = db.execute("SELECT * FROM campaigns WHERE state IN ('queued','running') AND deadline + ? < ?",
                          (CALL_TIMEOUT + 30, now)).fetchall()
        for row in rows:
            report = json.loads(row["report"])
            self._finish(db, report, "stopped", "worker_interrupted_or_expired")

    def _finish(self, db, report, state, reason):
        report.update(status=state, stop_reason=reason, finished_at=timestamp())
        for trial in report["trials"]:
            if trial["status"] == "running":
                trial["status"] = "interrupted"
            elif trial["status"] == "pending":
                trial["status"] = "skipped"
        report["repeatability"] = repeatability(report["trials"])
        changed = db.execute("UPDATE campaigns SET state=?,report=? WHERE id=? AND state IN ('queued','running')",
                             (state, json_text(report), report["id"]))
        if changed.rowcount:
            self.archive(report)

    def archive(self, report):
        # The DB remains the journal. Replace one complete human-readable JSON file atomically.
        destination = self.directory / (report["id"] + ".json")
        temp = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.directory, delete=False)
        try:
            with temp:
                json.dump(report, temp, indent=2, ensure_ascii=False, allow_nan=False)
                temp.write("\n")
                temp.flush()
                os.fsync(temp.fileno())
            os.replace(temp.name, destination)
        finally:
            Path(temp.name).unlink(missing_ok=True)

    def create(self, identifier, profile, minutes):
        if profile not in PROFILES or type(minutes) is not int or not 1 <= minutes <= MAX_WALL_MINUTES:
            raise ValueError("Invalid plan")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            self._expire(db, time.time())
            prior = db.execute("SELECT * FROM campaigns WHERE id=?", (identifier,)).fetchone()
            if prior is not None:
                if prior["profile"] != profile or prior["minutes"] != minutes:
                    raise LabError("request_id_conflict")
                return identifier
            if db.execute("SELECT 1 FROM campaigns WHERE state IN ('queued','running') LIMIT 1").fetchone():
                raise LabError("campaign_active")
            if db.execute("SELECT count(*) FROM campaigns").fetchone()[0] >= 200:
                raise LabError("archive_full")
            trials = plan(profile)
            now = time.time()
            report = {"schema": "medicore.cellgemma.campaign.v1", "id": identifier, "profile": profile,
                      "created_at": timestamp(), "status": "queued", "evidence_level": "retrospective_comparison",
                      "question": "Dans A549, CellGemma retrouve-t-il le sens et le classement des variations mesurées après exposition au vorinostat ?",
                      "limits": {"wall_minutes": minutes, "planned_trials": len(trials), "gpu_slots": 1,
                                 "max_http_attempts": len(trials) + 1, "max_tokens_per_call": 50,
                                 "compute": "local_gpu", "cloud_compute_calls": 0},
                      "reference": reference_info(), "observed_samples": json.loads(BENCHMARK.read_bytes())["observations"],
                      "runner_sha256": digest_code(), "decoder_environment": versions(),
                      "method": {"ranking": "Spearman with average ties on the fixed panel, per condition",
                                 "direction": "sign agreement where absolute observed RMA difference >= 0.25",
                                 "comparators": ["CellGemma", "Tahoe training mean", "persist measured 6h change to 24h"],
                                 "comparison_units": "Compare only ranks and directions, not absolute scales",
                                 "seed_policy": "requested seeds sent only if supported and confirmed by the GPU server"},
                      "trials": trials, "repeatability": []}
            db.execute("INSERT INTO campaigns(id,profile,minutes,state,created,deadline,report) VALUES(?,?,?,'queued',?,?,?)",
                       (identifier, profile, minutes, now, now + 60 * minutes, json_text(report)))
        return identifier

    def get(self, identifier):
        with self.db() as db:
            self._expire(db, time.time())
            row = db.execute("SELECT report,cancel FROM campaigns WHERE id=?", (identifier,)).fetchone()
            if row is None:
                raise LabError("unknown_campaign")
            report = {**json.loads(row["report"]), "cancel_requested": bool(row["cancel"])}
            if report["status"] in END_STATES and not (self.directory / (identifier + ".json")).exists():
                self.archive(report)
            return report

    def list(self):
        with self.db() as db:
            self._expire(db, time.time())
            rows = db.execute("SELECT id, profile, state, created, cancel FROM campaigns ORDER BY created DESC LIMIT 200")
            return [dict(r) for r in rows]

    def cancel(self, identifier):
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT state,report FROM campaigns WHERE id=?", (identifier,)).fetchone()
            if row is None:
                raise LabError("unknown_campaign")
            if row["state"] in ACTIVE:
                db.execute("UPDATE campaigns SET cancel=1 WHERE id=?", (identifier,))
            if row["state"] == "queued":
                self._finish(db, json.loads(row["report"]), "stopped", "cancelled")
        return self.get(identifier)

    def claim(self):
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            self._expire(db, time.time())
            row = db.execute("SELECT * FROM campaigns WHERE state='queued' ORDER BY created LIMIT 1").fetchone()
            if not row:
                return None
            report = json.loads(row["report"])
            report.update(status="running", started_at=timestamp())
            db.execute("UPDATE campaigns SET state='running',report=? WHERE id=?", (json_text(report), row["id"]))
            return report, row["deadline"]

    def checkpoint(self, report):
        with self.db() as db:
            cur = db.execute("UPDATE campaigns SET report=? WHERE state='running' AND id=?", (json_text(report), report["id"]))
            return cur.rowcount == 1

    def cancellation(self, identifier):
        with self.db() as db:
            row = db.execute("SELECT state,cancel FROM campaigns WHERE id=?", (identifier,)).fetchone()
            return not row or row["state"] != "running" or row["cancel"]

    def finish(self, report, state, reason=None):
        with self.db() as db:
            self._finish(db, report, state, reason)


class Worker:
    def __init__(self, queue, probe=health, infer=run_trial):
        self.queue, self.probe, self.infer = queue, probe, infer
        self.wake = threading.Event()
        self.closing = threading.Event()
        self.guard = threading.Lock()
        self.thread = None

    def start(self):
        with self.guard:
            if self.thread is None or not self.thread.is_alive():
                self.closing.clear()
                self.thread = threading.Thread(target=self.loop, name="cellgemma-campaign", daemon=True)
                self.thread.start()
        self.wake.set()

    def close(self):
        self.closing.set()
        self.wake.set()

    def loop(self):
        while not self.closing.is_set():
            self.wake.wait(30)
            self.wake.clear()
            if self.closing.is_set():
                return
            try:
                self.once()
            except (OSError, sqlite3.Error):
                # Persistent storage must be writable before another GPU call can be admitted.
                continue

    def once(self):
        claimed = self.queue.claim()
        if not claimed:
            return
        report, deadline = claimed
        attempts = 0

        def check():
            if self.closing.is_set() or self.queue.cancellation(report["id"]):
                raise LabError("cancelled")
            if deadline - time.time() < 2:
                raise LabError("time_budget")

        try:
            for trial in report["trials"]:
                check()
                gpu = self.probe()
                if gpu["revision"] != report["reference"]["model_revision"]:
                    raise LabError("revision_mismatch")
                if not (gpu["loaded"] and gpu["gpu_available"] and gpu["enabled"]):
                    raise LabError("gpu_unavailable")
                trial.update(status="running", started_at=timestamp(), gpu=gpu)
                while True:
                    check()
                    attempts += 1
                    trial["attempts"] += 1
                    if not self.queue.checkpoint(report):
                        return
                    try:
                        result = self.infer(trial, gpu, min(CALL_TIMEOUT, max(1, int(deadline-time.time()))))
                        break
                    except LabError as exc:
                        # Only a definitive "busy" response warrants a retry. Never replay an ambiguous call.
                        other_trials = sum(t["status"] == "pending" for t in report["trials"])
                        if exc.code != "gpu_busy" or attempts + other_trials >= report["limits"]["max_http_attempts"]:
                            raise
                        self.closing.wait(1)
                trial.update(result, status="completed", finished_at=timestamp())
                if not self.queue.checkpoint(report):
                    return
            self.queue.finish(report, "completed")
        except Exception as exc:
            reason = exc.code if isinstance(exc, LabError) else "technical_check_failed"
            for trial in report["trials"]:
                if trial["status"] == "running":
                    trial.update(status="interrupted" if reason in ("cancelled","time_budget") else "failed",
                                 error=reason, finished_at=timestamp())
            self.queue.finish(report, "stopped" if reason in ("cancelled","time_budget") else "failed", reason)


def default_queue():
    return Queue(os.getenv("CELLGEMMA_LAB_DIR") or Path.home() / "medimind-cellgemma" / "research-lab")
