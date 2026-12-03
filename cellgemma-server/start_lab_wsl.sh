#!/usr/bin/env bash
# Optional companion for an already running CellGemma /predict service on 8317.
set -euo pipefail
base=/mnt/c/Users/Pc/AppData/Local/MedimindNexus/CellGemma
runtime="$HOME/medimind-cellgemma"
export HF_HOME="$runtime/hf-cache" HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
export OMP_NUM_THREADS=2 MKL_NUM_THREADS=2
export CELLGEMMA_INFERENCE_TOKEN="$(cat "$base/inference.token")"
cd "$(dirname "$0")"
exec "$runtime/.venv/bin/python" -m uvicorn lab_api:app --host 127.0.0.1 --port 8318 --no-access-log
