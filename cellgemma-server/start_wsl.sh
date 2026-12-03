#!/usr/bin/env bash
set -euo pipefail
# Experimental research-only inference. Invoked by the Windows bootstrap.
BASE=/mnt/c/Users/Pc/AppData/Local/MedimindNexus/CellGemma
VENV=/home/raph/medimind-cellgemma/.venv
SERVER="$BASE/server"
if [[ ! -x "$VENV/bin/python" || ! -f "$SERVER/main.py" || ! -r "$BASE/inference.token" ]]; then
  echo "CellGemma Linux runtime is not configured" >&2
  exit 1
fi
export HF_HOME="${HOME}/medimind-cellgemma/hf-cache"
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
export OMP_NUM_THREADS=2
export MKL_NUM_THREADS=2
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
export CELLGEMMA_INFERENCE_TOKEN="$(cat "$BASE/inference.token")"
export CELLGEMMA_ALLOW_INFERENCE="${CELLGEMMA_ALLOW_INFERENCE:-false}"
export CELLGEMMA_PRELOAD="${CELLGEMMA_PRELOAD:-false}"
cd "$SERVER"
echo "$$" > "/home/raph/medimind-cellgemma/server.pid"
exec "$VENV/bin/python" -m uvicorn main:app --host 127.0.0.1 --port 8317
