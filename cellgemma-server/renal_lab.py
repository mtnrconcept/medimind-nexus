"""Public renal research notebook. All remote operations are fixed, read-only public queries."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import sqlite3
import time
from urllib.parse import urlencode

from lab_sources import EUTILS, fetch

DAY = 86400
PMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/search?"
TRIALS = "https://clinicaltrials.gov/api/v2/studies/"
DEFAULT = Path.home() / "medimind-cellgemma" / "research-lab"
# Each extraction concerns a specific comparison, population and endpoint.
STUDIES = {
    "40354041": ("tac-mmf", "NCT04048161", "FRNS/SDNS pédiatrique, 270 participants", "survie sans rechute à 12 mois", "favorable", "Survie sans rechute plus longue sous tacrolimus.", "Profils de sécurité similaires pendant le suivi."),
    "42704437": ("tac-mmf", None, "FRNS/SDNS pédiatrique, 40 participants", "survie sans rechute à 6 mois", "indéterminé", "Différence non significative dans cet essai pilote.", "Créatinine plus élevée et DFG estimé plus bas dans le groupe tacrolimus."),
    "29913001": ("rtx-tac", "NCT02438982", "SDNS pédiatrique, 120 participants", "survie sans rechute à 12 mois", "favorable", "Davantage de participants sans rechute sous rituximab.", "Suivi de douze mois, tolérance à plus long terme à documenter."),
    "24965823": ("rtx-placebo", None, "FRNS/SDNS compliqué, début dans l’enfance", "temps jusqu’à la rechute", "favorable", "Délai médian avant rechute plus long sous rituximab.", "Petit effectif, événements rares difficiles à évaluer."),
}
REVIEWED_ABSTRACTS = {
    "42704437":"e49215f6dda64e7e0a7cd2040edabf1e1cbb130145554a1dd5b75b6c538242fa",
    "40354041":"0038512592e6f05eeaad4a233011ca73cb32f137ce66a23b618a4baa6ac7073e",
    "29913001":"5a629137b5b653b6a60694d6bc18d15e3e81dff1d14959a054f1f9a77d415f72",
    "24965823":"fc47cf588819d81270e2f66aa286ab4d0c25e82dbb6b9f4b7210dbff94440ffb",
}
TOPICS = {
    "tac-mmf": ("Tacrolimus et mycophénolate", "tacrolimus AND mycophenolate"),
    "rtx-tac": ("Rituximab et tacrolimus", "rituximab AND tacrolimus"),
    "rtx-placebo": ("Rituximab et placebo", "rituximab AND placebo"),
}
REFINEMENTS = ("", " AND (safety OR toxicity OR adverse)", " AND (follow-up OR replication OR randomised OR randomized)")
def pubmed_fallback(topic, phase):
    """Retrieve citation leads only when the primary search service is unavailable."""
    terms = [t.strip() for t in TOPICS[topic][1].split(" AND ")]
    query = '"nephrotic syndrome"[tiab] AND (child*[tiab] OR pediatric[tiab] OR paediatric[tiab]) AND ' + " AND ".join(t+"[tiab]" for t in terms)
    if phase == "1":
        query += " AND (safety[tiab] OR toxicity[tiab] OR adverse[tiab])"
    elif phase == "2":
        query += " AND (follow-up[tiab] OR replication[tiab] OR randomized[tiab] OR randomised[tiab])"
    data=json.loads(fetch(EUTILS+"esearch.fcgi?"+urlencode({"db":"pubmed","term":query,"retmode":"json","retmax":8,"sort":"pub_date"}),90000))
    ids=data["esearchresult"]["idlist"]
    if not isinstance(ids,list) or len(ids)>8 or not all(re.fullmatch(r"[1-9][0-9]{0,8}",p) for p in ids):
        raise ValueError("invalid_pubmed_ids")
    if not ids:
        return []
    entries=json.loads(fetch(EUTILS+"esummary.fcgi?"+urlencode({"db":"pubmed","id":",".join(ids),"retmode":"json"}),150000))["result"]
    return [{"id":p,"title":entries[p]["title"][:500],"source":"PubMed","isRetracted":"Y"
             if any("retract" in t.lower() for t in entries[p].get("pubtype",[])) else "N"} for p in ids]


def retrieve(kind, value):
    if kind == "registry":
        if value not in {s[1] for s in STUDIES.values() if s[1]}:
            raise ValueError("unknown_registry")
        data = json.loads(fetch(TRIALS + value, 900000))
        protocol = data["protocolSection"]
        if protocol["identificationModule"]["nctId"] != value:
            raise ValueError("registry_id")
        return {"id":value, "results_posted":data.get("hasResults") is True,
                "endpoints":[s["measure"][:320] for s in protocol.get("outcomesModule", {}).get("primaryOutcomes", [])[:4]]}
    if kind == "anchors":
        query = "SRC:MED AND (" + " OR ".join("EXT_ID:"+p for p in STUDIES) + ")"
    else:
        topic, phase = value.split("/")
        query = 'SRC:MED AND TITLE_ABS:"nephrotic syndrome" AND (child* OR pediatric OR paediatric) AND ' + TOPICS[topic][1] + REFINEMENTS[int(phase)]
    params = {"query":query, "format":"json", "resultType":"core" if kind == "anchors" else "lite", "pageSize":8}
    if kind != "anchors":
        params["sort"] = "FIRST_PDATE_D desc"
    try:
        response = json.loads(fetch(PMC + urlencode(params), 700000))
    except (OSError,ValueError):
        if kind != "search":
            raise
        return pubmed_fallback(topic,phase)
    records = response["resultList"]["result"]
    if not isinstance(records,list) or len(records)>8:
        raise ValueError("invalid_records")
    result = []
    for item in records:
        pmid = item["id"]
        if item.get("source") != "MED" or not re.fullmatch(r"[1-9][0-9]{0,8}",pmid):
            raise ValueError("invalid_pmid")
        if kind == "anchors" and pmid not in STUDIES:
            raise ValueError("unexpected_record")
        types = item.get("pubTypeList", {}).get("pubType", [])
        result.append({"id":pmid,"source":"MED","title":item["title"][:500],
                       "abstract_hash":sha256(item.get("abstractText","").encode()).hexdigest(),
                       "isRetracted":"Y" if item.get("isRetracted")=="Y" or any("retract" in t.lower() for t in types) else "N"})
    return result


def assess(anchors, registers):
    rows = []
    for key,(title, _) in TOPICS.items():
        studies = []
        for pmid,(topic, trial, population, endpoint, direction, result, risk) in STUDIES.items():
            source = anchors.get(pmid)
            if topic != key or not source or source.get("isRetracted") != "N" or source.get("abstract_hash") != REVIEWED_ABSTRACTS[pmid]:
                continue
            studies.append(dict(pmid=pmid, trial=trial, population=population, endpoint=endpoint,
                                direction=direction, result=result, risk=risk, registry=registers.get(trial)))
        mixed = len({s["direction"] for s in studies}) > 1
        status = "preuve à vérifier" if not studies else "résultats à confronter" if mixed else "signal clinique documenté"
        question = ("Le résultat se reproduit-il au même horizon, avec un suivi rénal comparable ?" if mixed
                    else "Les effets et les événements indésirables se reproduisent-ils dans une cohorte indépendante ?" if studies
                    else "Les publications sources sont-elles disponibles et toujours valides ?")
        renal_signal = any(s["pmid"] == "42704437" for s in studies)
        risk = "signal rénal rapporté" if renal_signal else "risques à plus long terme à préciser"
        plausibility = "incertaine au même horizon" if mixed else "compatible avec cet essai" if studies else "non évaluée"
        evidence = str(len(studies)) + " essai(s) randomisé(s) examiné(s)"
        rows.append(dict(risk=risk, plausibility=plausibility, evidence=evidence, id=key, title=title, interpretation=status, question=question, studies=studies,
                         priority=0 if renal_signal or mixed else 1 if not studies else 2))
    return sorted(rows, key=lambda r:(r["priority"], r["id"]))


def controls(directory):
    expected = {"vina": ("heavy_atom_rmsd_angstrom","vina_kcal_mol"),
                "boltz": ("ca_rmsd_angstrom","ligand_rmsd_angstrom"),
                "qdk": ("absolute_error","qdk_local_seconds","cpu_seconds")}
    results = {}
    for name, fields in expected.items():
        path = directory / "controls" / (name + ".json")
        try:
            if path.stat().st_size > 32768:
                continue
            result = json.loads(path.read_text())
            metrics = result["metrics"]
            if result["inputs"]["control"] != name or not all(type(metrics[k]) in (float,int) and math.isfinite(metrics[k]) for k in fields):
                continue
            results[name] = {k:metrics[k] for k in fields}
        except (OSError,ValueError,TypeError,KeyError):
            continue
    return results


def read_report(directory):
    path = directory / "renal.sqlite3"
    if not path.exists():
        return None
    with closing(sqlite3.connect(path)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='report'").fetchone():
            return None
        row = db.execute("SELECT payload FROM report WHERE id=1").fetchone()
        return {**json.loads(row[0]), "controls":controls(directory)} if row else None


def refresh(directory, now=None):
    now = int(time.time() if now is None else now)
    directory.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(directory / "renal.sqlite3", timeout=60)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY, fetched INTEGER, retry INTEGER, value TEXT, error TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS report(id INTEGER PRIMARY KEY, checked INTEGER, phase INTEGER, payload TEXT)")
        db.execute("BEGIN IMMEDIATE")
        old = db.execute("SELECT checked, phase, payload FROM report WHERE id=1").fetchone()
        revision = sha256(Path(__file__).read_bytes()).hexdigest()
        previous = json.loads(old[2]) if old else {}
        suggestion = None
        try:
            proposal = json.loads((directory/"next-research.json").read_text())
            pmid = proposal["pmid"]
            prior = {s["pmid"] for q in previous.get("questions",[]) for s in q["studies"]}
            if (pmid in prior and proposal["topic"] == STUDIES[pmid][0] and proposal["focus"] in (1,2)
                    and re.fullmatch(r"[a-f0-9]{64}",proposal["fingerprint"])
                    and 0 <= now-proposal["reviewed_at"] <= 7*DAY
                    and proposal["fingerprint"] != previous.get("last_agent_decision")):
                suggestion = proposal
        except (OSError,ValueError,TypeError,KeyError):
            pass
        if old and previous.get("revision") == revision and now-old[0] < 3600 and not suggestion:
            return previous
        failed = bool(previous.get("errors"))
        phase = old[1] if old and (failed or now-old[0] < DAY and now//DAY == old[0]//DAY) else (old[1]+1)%3 if old else 0
        requests = [("anchors","fixed")] + [("registry",n) for n in sorted({s[1] for s in STUDIES.values() if s[1]})]
        last_questions = {q["id"]:q for q in previous.get("questions",[])}
        for key in TOPICS:
            # Alternate safety, replication and broad surveillance. An unresolved signal
            # triggers a safety search first, independently for each comparison.
            mixed = last_questions.get(key,{}).get("interpretation") == "résultats à confronter"
            focus = (phase + int(mixed)) % len(REFINEMENTS)
            if suggestion and suggestion["topic"] == key:
                focus = suggestion["focus"]
            requests.append(("search",f"{key}/{focus}"))
        cached = {key:(fetched,retry,json.loads(v),error) for key,fetched,retry,v,error in db.execute("SELECT * FROM cache")}
        for key in previous.get("errors",[]):
            if key.startswith("search:") and key in cached:
                item=("search",key.split(":",1)[1])
                if item not in requests:
                    requests.append(item)
        def needs_fetch(job):
            kind,v = job
            entry=cached.get(kind+":"+v)
            return entry is None or entry[1] <= now or (entry[3] and previous.get("revision") != revision)
        todo = [job for job in requests if needs_fetch(job)]
        def get(job):
            kind,v = job
            try:
                return kind+":"+v, (now, now+DAY, retrieve(kind,v), None)
            except (OSError,ValueError,TypeError,KeyError):
                old_value = cached.get(kind+":"+v, (None,0,None,None))
                return kind+":"+v,(old_value[0],now+3600,old_value[2],"source indisponible")
        with ThreadPoolExecutor(max_workers=2) as pool:
            for key, entry in pool.map(get,todo):
                cached[key] = entry
                fetched,retry,data,err = entry
                db.execute("INSERT OR REPLACE INTO cache VALUES(?,?,?,?,?)",(key,fetched,retry,json.dumps(data),err))
        anchors = {s["id"]:s for s in (cached["anchors:fixed"][2] or [])}
        registers = {n:v[2] for key,v in cached.items() if key.startswith("registry:") for n in [key.split(":")[1]]}
        questions = assess(anchors,registers)
        sources = []
        graph = []
        for q in questions:
            leads = {}
            for i in range(len(REFINEMENTS)):
                for s in cached.get(f"search:{q['id']}/{i}",(None,None,[]))[2] or []:
                    if s["id"] not in STUDIES and s["isRetracted"]=="N":
                        leads[s["id"]] = s["title"]
            q["to_review"] = [{"pmid":p,"title":t} for p,t in list(leads.items())[:12]]
            for s in q["studies"]:
                graph.append([q["id"],"évalué dans","PMID:"+s["pmid"]])
                if s["trial"]:
                    graph.append(["PMID:"+s["pmid"],"déclare le registre",s["trial"]])
            for s in q["to_review"]:
                graph.append([q["id"],"publication à examiner","PMID:"+s["pmid"]])
        for kind,v in requests:
            key=kind+":"+v
            fetched,_,_,error=cached[key]
            sources.append(dict(key=key, fetched=fetched, stale=bool(error), error=error,
                                fallback=any(item.get("source")=="PubMed" for item in (cached[key][2] or [])) if kind=="search" else False))
        report = {"revision":revision, "schema":"medimind.renal.v1","checked":datetime.fromtimestamp(now,timezone.utc).isoformat(),
                  "questions":questions,"graph":graph,"sources":sources,"errors":[s["key"] for s in sources if s["error"]],
                  "last_agent_decision":suggestion["fingerprint"] if suggestion else previous.get("last_agent_decision"),
                  "missing_anchors":sorted(set(STUDIES)-{s["pmid"] for q in questions for s in q["studies"]}), "phase":phase}
        db.execute("CREATE TABLE IF NOT EXISTS history(digest TEXT PRIMARY KEY, checked INTEGER, payload TEXT)")
        signature = sha256(json.dumps([questions,graph,report["missing_anchors"]],sort_keys=True).encode()).hexdigest()
        db.execute("INSERT OR IGNORE INTO history VALUES(?,?,?)",(signature,now,json.dumps(report,ensure_ascii=False)))
        db.execute("DELETE FROM history WHERE digest IN (SELECT digest FROM history ORDER BY checked DESC LIMIT -1 OFFSET 180)")
        db.execute("INSERT OR REPLACE INTO report VALUES(1,?,?,?)",(now,phase,json.dumps(report,ensure_ascii=False)))
        return report


def publish_shelf(directory, report):
    """Fixed scientific fields only. Titles from search results stay outside agent instructions."""
    shelf = directory / "public-shelf"
    shelf.mkdir(exist_ok=True)
    lines = ["# MediMind Nexus · Veille rénale", "", "Revue du " + report["checked"], "",
             "Questions de recherche en néphrologie pédiatrique. Validation clinique et expérimentale requise."]
    measurements = report.get("controls",controls(directory))
    for name, keys in measurements.items():
        lines.extend(["", "Contrôle " + name + " · " + ", ".join(f"{k} = {v:.5g}" for k,v in keys.items())])
    for q in report["questions"]:
        lines += ["", "## " + q["title"], "", q["interpretation"] + ". " + q["question"], q["evidence"] + " · " + q["plausibility"] + " · " + q["risk"]]
        for s in q["studies"]:
            lines += ["", s["population"] + " · " + s["endpoint"] + ". " + s["result"] + " " + s["risk"],
                      "https://pubmed.ncbi.nlm.nih.gov/" + s["pmid"] + "/"]
            if s["registry"]:
                lines += ["Registre " + s["trial"] + " · " + ", ".join(s["registry"]["endpoints"]),
                          "https://clinicaltrials.gov/study/" + s["trial"]]
        for p in q["to_review"]:
            lines.append("Référence à examiner · https://pubmed.ncbi.nlm.nih.gov/" + p["pmid"] + "/")
    lines += ["", "Sources en erreur · " + (", ".join(report["errors"]) or "aucune lors du dernier contrôle")]
    import os
    from tempfile import NamedTemporaryFile
    with NamedTemporaryFile(mode="w", encoding="utf-8",dir=shelf,delete=False) as tmp:
        tmp.write("\n".join(lines)+"\n")
    os.replace(tmp.name,shelf/"renal-review.md")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["tick","status","export"])
    parser.add_argument("--directory", type=Path, default=DEFAULT)
    parser.add_argument("--exchange", type=Path, help="Local cross-runtime directory for the public report and review choice")
    args = parser.parse_args()
    if args.action == "tick" and args.exchange:
        from discovery_review import write_json
        args.exchange.mkdir(parents=True,exist_ok=True)
        args.directory.mkdir(parents=True,exist_ok=True)
        decision=args.exchange/"next-research.json"
        if decision.is_file() and decision.stat().st_size<=4096:
            try:
                write_json(args.directory/"next-research.json",json.loads(decision.read_text(encoding="utf-8")))
            except (ValueError,OSError):
                pass
    data = refresh(args.directory) if args.action == "tick" else read_report(args.directory)
    if not data:
        raise SystemExit("Aucun cycle rénal enregistré")
    if args.action == "tick":
        publish_shelf(args.directory,data)
        if args.exchange:
            publish_shelf(args.exchange,{**data,"controls":controls(args.directory)})
    if args.action == "export":
        print(json.dumps(data,ensure_ascii=False,indent=2))
    else:
        print(json.dumps({k:data[k] for k in ("checked","errors","missing_anchors","phase")}))
