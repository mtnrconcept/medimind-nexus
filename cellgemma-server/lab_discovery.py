"""Retrospective evidence rules for the human A549/vorinostat research notebook."""
import hashlib
import json
import math
import statistics
from pathlib import Path

DATA = Path(__file__).with_name("benchmarks")
PROTOCOL_FILE = DATA / "discovery-protocol.json"
EXTERNAL = DATA / "a549-external.json"


def load_protocol():
    return json.loads(PROTOCOL_FILE.read_bytes())


def file_sha(path):
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def choose_candidates(rows, protocol):
    chosen = []
    for row in rows:
        low, high = (row[k] - row["vehicle"] for k in ("low", "high"))
        if low * high <= 0 or min(abs(low), abs(high)) < protocol["screen_min_rma_each"]:
            continue
        if abs(high) < protocol["screen_min_rma_high"]:
            continue
        chosen.append({"gene": row["gene"], "direction": 1 if high > 0 else -1,
                       "delta_rma_1um": round(low, 5), "delta_rma_5um": round(high, 5)})
    return sorted(chosen, key=lambda v: (-min(abs(v["delta_rma_1um"]), abs(v["delta_rma_5um"])), v["gene"]))


def evidence(direction, value, protocol):
    if not value or any(value.get(key) is None for key in ("lfc", "padj")):
        return "missing"
    change, adjusted = value["lfc"], value["padj"]
    if not math.isfinite(change) or not math.isfinite(adjusted) or not 0 <= adjusted <= 1:
        return "missing"
    if adjusted > protocol["external_max_adjusted_p"] or abs(change) < math.log2(protocol["external_min_fold"]):
        return "inconclusive"
    return "supported" if change * direction > 0 else "opposite"


def independent_studies(studies):
    seen = set()
    accepted = []
    for study in studies:
        keys = {("series", study["series"]), ("pmid", study["pmid"]), ("lab", study["lab"].strip().casefold())}
        keys.update(("sample", v) for v in study["samples"] + study.get("biosamples", []))
        if keys & seen:
            continue
        accepted.append(study)
        seen.update(keys)
    return accepted


def level_for(comparisons, exact_dose):
    exact = [v["outcome"] for v in comparisons if v["dose_um"] == exact_dose]
    all_results = {v["outcome"] for v in comparisons}
    if {"supported", "opposite"} <= all_results:
        return "mixed"
    if exact.count("supported") >= 2:
        return "replicated"
    if "supported" in exact:
        return "one_exact"
    if "supported" in all_results:
        return "cross_dose"
    if "opposite" in all_results:
        return "opposite"
    return "inconclusive"


def analyse(panel, studies, protocol):
    accepted = independent_studies(studies)
    candidates = choose_candidates(panel, protocol)
    for row in candidates:
        comparisons = []
        for study in accepted:
            values = study["24"].get(row["gene"])
            outcome = evidence(row["direction"], values, protocol)
            record = {"series": study["series"], "dose_um": study["dose_um"],
                      "outcome": outcome, "lfc": values and values["lfc"], "padj": values and values["padj"]}
            if outcome == "supported" and "48" in study:
                late = study["48"].get(row["gene"])
                record.update(followup_48h=evidence(row["direction"], late, protocol), values_48h=late)
            comparisons.append(record)
        row.update(studies=comparisons, level=level_for(comparisons, protocol["exact_dose_um"]))
    return candidates


def model_observations(reports, expected_hash):
    runs, ids, excluded = {}, [], []
    for report in reports:
        if (report.get("schema") != "medicore.cellgemma.campaign.v1" or report.get("status") != "completed"
                or report.get("reference", {}).get("sha256") != expected_hash):
            excluded.append(report.get("id"))
            continue
        ids.append(report["id"])
        for trial in report["trials"]:
            if trial["status"] != "completed":
                continue
            metrics = trial["comparison"]["metrics"]
            rho = metrics["cellgemma"]["spearman"]
            baseline = metrics["training_mean"]["spearman"]
            dose = trial["input"]["perturbation"]["concentration_um"]
            if rho is not None and baseline is not None and all(math.isfinite(x) for x in (rho, baseline)):
                runs.setdefault(dose, []).append((rho, rho - baseline))
    results = []
    for dose, pairs in sorted(runs.items()):
        median = lambda vals: round(statistics.median(vals), 4)
        results.append({"dose_um": dose, "runs": len(pairs), "median_rho": median(v[0] for v in pairs),
                        "median_gain_over_training_mean": median(v[1] for v in pairs)})
    return {"campaign_ids": ids, "excluded_ids": excluded, "runs": sum(r["runs"] for r in results),
            "source_studies": int(bool(runs)), "per_dose": results}
