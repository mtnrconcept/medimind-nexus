"""Local GPU adapter. Public measured outcomes never enter the prediction request."""
from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import urllib.error
import urllib.request
from functools import lru_cache
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from lab_assay import MODEL, reference, score

ORIGIN = "http://127.0.0.1:8317"


class LabError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def call_local(path, body=None, timeout=5):
    token = os.environ.get("CELLGEMMA_INFERENCE_TOKEN", "")
    if not token:
        raise LabError("credential_unavailable")
    request = urllib.request.Request(ORIGIN + path, data=None if body is None else json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json", "Authorization": "Bearer " + token})
    class LocalOnly(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalOnly)
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read(100_001)
            if len(raw) > 100_000:
                raise LabError("invalid_model_response")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        raise LabError("gpu_busy" if exc.code == 429 else "inference_http_" + str(exc.code)) from None
    except (OSError, ValueError):
        raise LabError("runtime_unreachable") from None


def health():
    raw = call_local("/health")
    if not isinstance(raw, dict) or raw.get("model") != MODEL:
        raise LabError("unexpected_model")
    return {"model": MODEL, "revision": raw.get("revision"), "loaded": raw.get("loaded") is True,
            "enabled": raw.get("enabled") is True, "gpu_available": raw.get("gpu_available") is True,
            "supports_seed": raw.get("supports_seed") is True,
            "inference_runtime": raw.get("runtime")}


def versions():
    packages = {}
    for package in ("torch", "transformers", "bitsandbytes", "numpy", "safetensors"):
        try:
            packages[package] = version(package)
        except PackageNotFoundError:
            packages[package] = None
    return {"python": platform.python_version(), "packages": packages}


@lru_cache(maxsize=1)
def verify_control_file():
    import main
    from huggingface_hub import hf_hub_download
    ref = reference()
    if main.MODEL_REVISION != ref["model_revision"]:
        raise LabError("decoder_revision_mismatch")
    path = hf_hub_download(MODEL, "controls_sample.json", revision=main.MODEL_REVISION, local_files_only=True)
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != ref["control_file_sha256"]:
        raise LabError("control_checksum_mismatch")


def run_trial(trial, gpu, timeout):
    import main
    verify_control_file()
    payload = trial["input"].copy()
    if gpu["supports_seed"]:
        payload["seed"] = trial["requested_seed"]
    raw = call_local("/predict", payload, timeout=timeout)
    if (not isinstance(raw, dict) or raw.get("model") != MODEL or raw.get("dataset") != "tahoe" or
            raw.get("research_only") is not True or raw.get("evidence_level") != "computational_hypothesis" or
            raw.get("quantized_4bit") is not True or not isinstance(raw.get("residual_genes"), list) or
            not 0 < len(raw["residual_genes"]) <= 256 or
            not all(isinstance(g, str) and re.fullmatch(r"[+-][A-Z][A-Z0-9.-]{0,19}", g)
                    for g in raw["residual_genes"]) or not raw.get("expression_changes")):
        raise LabError("invalid_model_response")
    used_seed = raw.get("generation_seed")
    if gpu["supports_seed"] and used_seed != trial["requested_seed"]:
        raise LabError("seed_unconfirmed")
    source, cell, baseline, decoder = main.control_cell("tahoe", payload["control_cell_index"])
    signature = " ".join(raw["residual_genes"])
    # Recover the whole preselected panel, including non-generated genes at their mean baseline.
    names = [r["gene"] for r in reference()["observations"]]
    signed, decoded = main.reconstruct(signature, source, cell, baseline, decoder, panel=names)
    if signed != raw["residual_genes"]:
        raise LabError("invalid_model_signature")
    # Check that the local decoder reproduces the actual server's reported changes.
    _, top = main.reconstruct(signature, source, cell, baseline, decoder)
    returned = raw["expression_changes"]
    if len(top) != len(returned) or any(a["gene"] != b["gene"] or
            not all(abs(a[k] - b[k]) <= 1e-4 for k in ("predicted_expression", "predicted_change"))
            for a, b in zip(top, returned)):
        raise LabError("decoder_disagreement")
    controls = main.load_assay("tahoe")[0]
    if controls["cell_line_id"] != reference()["cell_line_id"]:
        raise LabError("cell_line_mismatch")
    return {"output": {k: raw[k] for k in ("model", "dataset", "residual_genes", "expression_changes",
                                           "quantized_4bit", "evidence_level", "research_only")},
            "applied_seed": used_seed, "decoded_cell_id": controls["cells"][payload["control_cell_index"]]["cell_id"],
            "generation": {"do_sample": True, "temperature": 0.7, "max_new_tokens": payload["max_new_tokens"],
                           "seed_confirmed": gpu["supports_seed"]},
            "comparison": score({r["gene"]: r for r in decoded}, payload["perturbation"]["concentration_um"])}
