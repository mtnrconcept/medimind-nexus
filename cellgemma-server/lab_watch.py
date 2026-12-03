"""Local, resumable scientific watch. No model calls, paid APIs or patient data."""
import argparse
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import threading
import time
import uuid

from lab_assay import BENCHMARK, reference
from lab_discovery import EXTERNAL, PROTOCOL_FILE, analyse, file_sha, independent_studies, load_protocol, model_observations
from lab_jobs import default_queue
from lab_sources import Incompatible, geo_search, load_study, publications

DAY = 86400
LEVELS = ("replicated", "mixed", "one_exact", "cross_dose", "opposite", "inconclusive")


def encode(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def utc(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="seconds") if t else None


def empty_feed():
    return {"geo":None, "literature":{}, "examined":{}, "pending":[], "sources":{}, "errors":{}, "turn":0}


def explore(feed, candidates, protocol, genes, now):
    """Keep previously retrieved evidence on outages. At most two new series and one literature query per pass."""
    errors = {}
    try:
        result = geo_search()
        feed["geo"] = {**result, "at":utc(now)}
        known = set(feed["examined"]) | set(feed["sources"]) | {protocol["discovery_series"], protocol["frozen_replication_series"]}
        feed["pending"] = list(dict.fromkeys(feed["pending"] + [v for v in result["series"] if v not in known]))[:200]
    except (OSError, ValueError, KeyError, TypeError):
        errors["geo"] = "Catalogue GEO indisponible."
    for series in feed["pending"][:2]:
        if len(feed["sources"]) >= 20:
            errors["capacity"] = "Vingt séries ajoutées. Une revue du catalogue est nécessaire."
            break
        try:
            result = load_study(series, genes, protocol)
        except Incompatible as exc:
            feed["examined"][series] = {"status":"review", "reason":str(exc), "at":utc(now)}
        except (OSError, EOFError, ValueError, KeyError, TypeError):
            errors[series] = "Lecture incomplète. Nouvelle tentative prévue."
            feed["pending"].remove(series)
            feed["pending"].append(series)
            continue
        else:
            feed["sources"][series] = result
            feed["examined"][series] = {"status":"analyzed", "at":utc(now)}
        feed["pending"].remove(series)
    # Rotate searches across candidates, giving first priority to unresolved cross-study signals.
    prioritized = [r["gene"] for r in candidates if r["level"] in ("mixed","one_exact","cross_dose","replicated")]
    symbol = prioritized[feed["turn"] % len(prioritized)] if prioritized else None
    key = symbol or "A549"
    try:
        feed["literature"][key] = {**publications(symbol), "at":utc(now)}
        feed["turn"] += 1
    except (OSError, ValueError, KeyError, TypeError):
        errors["literature"] = "Recherche bibliographique indisponible."
    feed["errors"] = errors
    return feed


def next_question(rows):
    questions = (
        ("mixed", "Quelle étude indépendante à 5 µM permet de départager les effets opposés sur {g} à 24 h ?"),
        ("one_exact", "Une deuxième équipe retrouve-t-elle le changement de {g} à 5 µM et 24 h ?"),
        ("cross_dose", "Le changement de {g} se retrouve-t-il à 5 µM et 24 h dans une autre étude A549 ?"),
        ("replicated", "Quelles publications décrivent déjà cette observation sur {g} et ses limites ?"),
    )
    for level, text in questions:
        item = next((v for v in rows if v["level"] == level), None)
        if item:
            return {"gene":item["gene"], "text":text.format(g=item["gene"])}
    return {"gene":None, "text":"Une nouvelle étude indépendante avec témoins et répétitions permet-elle de tester les pistes indécises ?"}


def review_changes(previous, current):
    before = {r["gene"]:r["level"] for r in previous}
    for row in current:
        old, new = before.get(row["gene"]), row["level"]
        if old != new and (new in ("one_exact","replicated","mixed") or old == "replicated"):
            yield row["gene"], old, new


class Notebook:
    def __init__(self, queue):
        self.queue = queue
        self.path = queue.directory / "discovery.sqlite3"

    @contextmanager
    def db(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=8)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("""CREATE TABLE IF NOT EXISTS watch(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER DEFAULT 0,
                    lease TEXT, until REAL DEFAULT 0, checked REAL, next_net REAL DEFAULT 0, latest TEXT, feed TEXT, issue TEXT)""")
                db.execute("INSERT OR IGNORE INTO watch(id, feed) VALUES(1,?)", (encode(empty_feed()),))
                db.execute("CREATE TABLE IF NOT EXISTS findings(digest TEXT PRIMARY KEY, recorded REAL, data TEXT)")
                db.execute("""CREATE TABLE IF NOT EXISTS alerts(digest TEXT, gene TEXT, previous TEXT, level TEXT,
                              recorded REAL, PRIMARY KEY(digest,gene))""")
                yield db
        finally:
            db.close()

    def enable(self, value):
        if type(value) is not bool:
            raise ValueError("invalid_mode")
        with self.db() as db:
            # Invalidating the lease makes an in-flight update unpublishable after a pause.
            db.execute("UPDATE watch SET enabled=?, lease=NULL, until=0 WHERE id=1 AND enabled!=?", (value,value))

    def read(self):
        with self.db() as db:
            row = db.execute("SELECT w.*, f.data FROM watch w LEFT JOIN findings f ON w.latest=f.digest WHERE w.id=1").fetchone()
            history = db.execute("SELECT count(*) FROM findings").fetchone()[0]
            alerts = [dict(r) for r in db.execute("SELECT * FROM alerts ORDER BY recorded DESC,gene LIMIT 100")]
        feed = json.loads(row["feed"])
        return {"schema":"medicore.cellgemma.discovery.v1", "enabled":bool(row["enabled"]), "checked":utc(row["checked"]),
                "next_public_check":utc(row["next_net"]), "issue":row["issue"], "snapshots":history,
                "result":json.loads(row["data"]) if row["data"] else None, "alerts":alerts,
                "watch":{"geo":feed["geo"], "pending":feed["pending"],
                         "examined":dict(sorted(feed["examined"].items(), key=lambda kv:kv[1]["at"], reverse=True)[:200]),
                         "literature":feed["literature"], "errors":feed["errors"]}}

    def tick(self, now=None):
        now = time.time() if now is None else now
        token = str(uuid.uuid4())
        with self.db() as db:
            claimed = db.execute("UPDATE watch SET lease=?,until=? WHERE id=1 AND enabled=1 AND (lease IS NULL OR until<=?)",
                                 (token, now+600, now)).rowcount
            if not claimed:
                return False
            row = db.execute("SELECT * FROM watch WHERE id=1").fetchone()
        try:
            self._evaluate(row, token, now)
        except Exception:
            with self.db() as db:
                db.execute("UPDATE watch SET issue=?, lease=NULL,until=0 WHERE id=1 AND lease=?",
                           ("Analyse interrompue. La dernière évaluation reste consultable.", token))
            raise
        return True

    def _evaluate(self, row, token, now):
        p = load_protocol()
        if file_sha(BENCHMARK) != p["discovery_benchmark_sha256"]:
            raise ValueError("discovery_reference_changed")
        panel = reference()["observations"]
        frozen = json.loads(EXTERNAL.read_bytes())
        if file_sha(EXTERNAL) != p["external_panel_sha256"]:
            raise ValueError("replication_reference_changed")
        feed = json.loads(row["feed"])
        next_net = row["next_net"]
        if now >= next_net:
            initial = analyse(panel, [frozen, *feed["sources"].values()], p)
            explore(feed, initial, p, {v["gene"] for v in panel}, now)
            next_net = now + (3600 if feed["errors"] else DAY)
        studies = independent_studies([frozen, *[feed["sources"][k] for k in sorted(feed["sources"])]])
        # One consistent read of the campaign journal. Technical repeats never become biological observations.
        with self.queue.db() as db:
            db.execute("BEGIN")
            ids = [v[0] for v in db.execute("SELECT id FROM campaigns WHERE state='completed' ORDER BY id")]
            inputs = {"protocol":file_sha(PROTOCOL_FILE), "campaigns":ids, "external":file_sha(EXTERNAL),
                      "analyser":file_sha(Path(__file__).with_name("lab_discovery.py")), "watch":file_sha(Path(__file__)),
                      "reader":file_sha(Path(__file__).with_name("lab_sources.py")),
                      "external_studies":[[s["series"],s["matrix_sha256"],s["24h_file"]["sha256"],
                                            s.get("48h_file",{}).get("sha256")] for s in studies]}
            digest = hashlib.sha256(encode(inputs).encode()).hexdigest()
            if digest != row["latest"]:
                rows = analyse(panel, studies, p)
                counts = Counter(r["level"] for r in rows)
                reports = (json.loads(v[0]) for v in db.execute("SELECT report FROM campaigns WHERE state='completed' ORDER BY id"))
                summary = {"protocol":p, "recorded":utc(now), "inputs":inputs, "digest":digest, "panel":len(panel),
                           "model":model_observations(reports, p["discovery_benchmark_sha256"]),
                           "source_study":p["discovery_series"], "studies":[{k:v for k,v in s.items() if k not in ("24","48")} for s in studies],
                           "candidates":rows, "counts":{k:counts[k] for k in LEVELS}, "next_question":next_question(rows)}
            else:
                summary = None
        with self.db() as db:
            updated = db.execute("""UPDATE watch SET checked=?,next_net=?,latest=?,feed=?,issue=NULL,lease=NULL,until=0
                                    WHERE id=1 AND enabled=1 AND lease=?""", (now,next_net,digest,encode(feed),token))
            if updated.rowcount and summary is not None:
                last = db.execute("SELECT data FROM findings WHERE digest=?", (row["latest"],)).fetchone()
                previous = json.loads(last[0])["candidates"] if last else []
                for gene, old, new in review_changes(previous, summary["candidates"]):
                    db.execute("INSERT OR IGNORE INTO alerts VALUES(?,?,?,?,?)", (digest,gene,old,new,now))
                db.execute("INSERT OR IGNORE INTO findings VALUES(?,?,?)", (digest,now,encode(summary)))


class ResearchService:
    def __init__(self, notebook):
        self.notebook = notebook
        self.stop_event = threading.Event()
        self.wake = threading.Event()
        self.lock = threading.Lock()
        self.thread = None

    def start(self):
        with self.lock:
            if self.thread is None or not self.thread.is_alive():
                self.stop_event.clear()
                self.thread = threading.Thread(target=self.loop, name="cellgemma-research-watch", daemon=True)
                self.thread.start()
            self.wake.set()

    def close(self):
        self.stop_event.set()
        self.wake.set()

    def loop(self):
        while not self.stop_event.is_set():
            self.wake.wait(300)
            self.wake.clear()
            if self.stop_event.is_set():
                return
            try:
                self.notebook.tick()
            except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
                continue


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["enable", "pause", "tick", "status"])
    args = parser.parse_args()
    book = Notebook(default_queue())
    if args.action in ("enable", "pause"):
        book.enable(args.action == "enable")
    if args.action in ("enable", "tick"):
        book.tick()
    if args.action == "status":
        print(encode(book.read()))
