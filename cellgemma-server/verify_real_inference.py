"""Run a genuine CellGemma model against public reference data. No patient data."""
from __future__ import annotations

import math
import psutil
import torch
import time
import main

EXAMPLES = [
    {
        "model": main.MODEL_ID, "dataset": "tahoe", "control_cell_index": 0, "max_new_tokens": 128,
        "perturbation": {"type": "small_molecule", "target": "Panobinostat",
            "smiles": "Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1",
            "concentration_um": 0.5},
    },
    {
        "model": main.MODEL_ID, "dataset": "k562", "control_cell_index": 0, "max_new_tokens": 128,
        "perturbation": {"type": "crispr", "target": "MYC"},
    },
]

def verify():
    if not torch.cuda.is_available():
        raise RuntimeError("Real CUDA GPU required")
    print("GPU", torch.cuda.get_device_name(0), flush=True)
    print("FREE_RAM_GB", round(psutil.virtual_memory().available / 2**30, 1), flush=True)
    start = time.monotonic()
    main.load_model()
    print("WEIGHTS_LOADED_SECONDS", round(time.monotonic() - start, 1), flush=True)
    print("GPU_USED_GB", round(torch.cuda.memory_allocated() / 2**30, 2), flush=True)
    for example in EXAMPLES:
        payload = main.InferenceRequest.model_validate(example)
        genes, ctrl, baseline, decoder = main.control_cell(payload.dataset, payload.control_cell_index)
        prompt = main.build_prompt(payload, genes, ctrl, baseline)
        response = main.generate(prompt, payload.max_new_tokens)
        residual, changes = main.reconstruct(response, genes, ctrl, baseline, decoder)
        assert residual and changes, "Actual model did not produce valid genes"
        assert all(math.isfinite(c["predicted_expression"]) and c["predicted_expression"] >= 0 and
                   math.isfinite(c["predicted_change"]) for c in changes)
        print("REAL_RESULT", payload.dataset, len(residual), "genes", len(changes), "changes", flush=True)
    print("CELLGEMMA_REAL_INFERENCE_VERIFIED", main.MODEL_REVISION, flush=True)

if __name__ == "__main__":
    verify()
