"""Frozen retrospective comparison, separate from the inference prompt."""
from __future__ import annotations

import hashlib
import json
import math
import statistics
from functools import lru_cache
from pathlib import Path

MODEL = "google/cellgemma-e4b"
BENCHMARK = Path(__file__).with_name("benchmarks") / "a549-vorinostat.json"


@lru_cache(maxsize=1)
def reference():
    return json.loads(BENCHMARK.read_bytes())


def reference_info():
    return {**{k: v for k, v in reference().items() if k != "observations"},
            "sha256": hashlib.sha256(BENCHMARK.read_bytes()).hexdigest(),
            "gene_count": len(reference()["observations"])}


def plan(profile):
    # Paired concentrations use the same control and requested random seed.
    settings = [(0, 41)]
    if profile == "repeat":
        settings += [(0, 73), (1, 41)]
    elif profile != "screen":
        raise ValueError("Unknown campaign")
    drug = reference()["drug"]
    return [{"input": {"model": MODEL, "dataset": "tahoe", "control_cell_index": index,
                       "max_new_tokens": 50, "perturbation": {"type": drug["type"], "target": drug["target"],
                       "smiles": drug["smiles"], "concentration_um": dose}}, "requested_seed": seed,
             "status": "pending", "attempts": 0}
            for index, seed in settings for dose in (1.0, 5.0)]


def ranks(values):
    ordered = sorted(range(len(values)), key=values.__getitem__)
    result = [0.0] * len(values)
    i = 0
    while i < len(ordered):
        j = i + 1
        while j < len(ordered) and values[ordered[j]] == values[ordered[i]]:
            j += 1
        for idx in ordered[i:j]:
            result[idx] = (i + j - 1) / 2
        i = j
    return result


def metrics(pred, measured):
    if len(pred) != len(measured) or any(not math.isfinite(v) for v in (*pred, *measured)):
        raise ValueError("Unusable comparison")
    # Fixed before inference. Avoid interpreting tiny observed differences as directions.
    eligible = [(x, y) for x, y in zip(pred, measured) if abs(y) >= 0.25]
    rho = None
    if len(set(pred)) > 1 and len(set(measured)) > 1:
        rho = round(statistics.correlation(ranks(pred), ranks(measured)), 4)
    return {"genes": len(pred), "eligible_direction": len(eligible),
            "same_direction": sum(x * y > 0 for x, y in eligible), "spearman": rho}


def score(panel, dose):
    condition = {1.0: "low", 5.0: "high"}[dose]
    rows = []
    for obs in reference()["observations"]:
        changes = panel[obs["gene"]]
        rows.append({"gene": obs["gene"], "predicted_change": changes["predicted_change"],
                     "mean_change": changes["mean_change"],
                     "early_observed_change": obs[condition + "_6h"] - obs["vehicle_6h"],
                     "observed_change_24h": obs[condition] - obs["vehicle"]})
    measured = [r["observed_change_24h"] for r in rows]
    scores = {name: metrics([r[field] for r in rows], measured)
              for name, field in (("cellgemma", "predicted_change"), ("training_mean", "mean_change"),
                                  ("six_hour_persistence", "early_observed_change"))}
    return {"reference_condition": condition, "metrics": scores, "panel": rows}


def repeatability(trials):
    by_cell = {}
    output = []
    for trial in trials:
        if trial["status"] != "completed":
            continue
        inputs = trial["input"]
        key = inputs["control_cell_index"], inputs["perturbation"]["concentration_um"]
        values = {r["gene"]: r["predicted_change"] for r in trial["comparison"]["panel"]}
        if key in by_cell:
            first = by_cell[key]
            output.append({"control_cell_index": key[0], "concentration_um": key[1],
                           "genes": len(values), "mean_absolute_difference": statistics.mean(
                               abs(v - first[k]) for k, v in values.items())})
        else:
            by_cell[key] = values
    return output
