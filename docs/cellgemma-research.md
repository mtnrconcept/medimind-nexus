# CellGemma — laboratory integration

CellGemma is a Google DeepMind **experimental**, non-conversational single-cell perturbation model. It is not validated for diagnosis, prescribing, medical risk scoring or drug efficacy in humans. Its outputs remain isolated from patient records, cross-patient matching and clinical reasoning.

## Implemented components

- `src/pages/CellGemmaLab.tsx` — protected **Research → CellGemma** lab. A user with application role `admin` can configure a public-cell control and either the official Tahoe drug example or K562 knockdown example. Results show up/down residual genes and reconstructed gene-expression differences.
- `supabase/functions/cellgemma-research` — authenticated, admin-authorized Supabase HTTPS gateway. It validates all fields, rejects patient context and non-supported dataset/perturbation pairs, restricts request and output size, and returns only computational hypotheses. `CELLGEMMA_RESEARCH_ENABLED` defaults to off.
- `cellgemma-server/main.py` — isolated FastAPI GPU inference service using the official CellGemma model checkpoint, control samples, mean-delta baselines and assay-specific pretrained expression decoders. Requires a private Bearer token; inference is separately disabled by default.
- `tests/cellgemma-research.test.ts` and `cellgemma-server/test_main.py` — schema, authorization, fail-closed behavior and decoder regression tests using a controlled mock (they do **not** demonstrate a real model prediction).

### Processing

Public control cell expression + perturbation metadata → CellGemma Gemma 4 E4B → signed residual differentially expressed genes → dataset-specific ExpressionDecoder → estimated experimental expression. No personal health data is part of the contract.

Two demos are wired to *actual* official public controls:

| Mode | Dataset | Perturbation | Example |
| --- | --- | --- | --- |
| Drug screen | `tahoe` | Drug name, SMILES, concentration in µM | Panobinostat |
| Gene knockdown | `k562` | Gene present in official `kg_sentences.json` | MYC |

These are supported example tasks, **not treatment recommendations**. The demo requires downloading the actual official weights before inference; no sample output is fabricated.

## Model / GPU deployment

1. Allocate a **dedicated**, secured GPU host, not Vercel or a Supabase Edge Function. The model repository contains approximately 15.6 GB of weights and related experimental resources. Full bfloat16 inference requires about 18 GB GPU VRAM. Four-bit bitsandbytes quantization can reduce usage but must be tested for available VRAM, CUDA and prediction quality. RTX 3080 10 GB is not a verified compatible production configuration.
2. Use Python 3.12, CUDA-enabled PyTorch, a **Gemma 4-compatible** version of Transformers and bitsandbytes. Never use a Transformers version without `gemma4_text` support. Use `cellgemma-server/requirements.txt` for application dependencies and install PyTorch from the CUDA wheel index appropriate to the host. Keep dependencies isolated in a virtual environment.
3. Serve `cellgemma-server/main.py` through Uvicorn bound to localhost behind a TLS reverse proxy or private access gateway. **Do not expose Uvicorn or the model weights to the public internet.**
4. Provision `CELLGEMMA_INFERENCE_TOKEN` on the GPU server and the matching Supabase Edge secret. Configure `CELLGEMMA_INFERENCE_URL` on Supabase as a URL with an **HTTPS** origin and the exact `/predict` route. Do not copy either secret into source code, frontend variables, browser requests or logs.
5. Only after an authenticated real inference succeeds with the two official examples and a reference comparison, set `CELLGEMMA_ALLOW_INFERENCE=true` on the GPU server and `CELLGEMMA_RESEARCH_ENABLED=true` in Supabase. Until then both flags must remain **false**.
6. Deploy `cellgemma-research` with JWT verification **enabled**; check authorization using separate admin, non-admin and signed-out sessions. Check timeouts, decoder provenance, safe failures, audit requirements, privacy and reproducibility. Run an end-to-end test in a preview environment before releasing to production.

### Example environment configuration (never commit credentials)

GPU server: `CELLGEMMA_INFERENCE_TOKEN`, `CELLGEMMA_ALLOW_INFERENCE=false`, optionally `CELLGEMMA_MODEL_REVISION=6212145e0131d3744171739ea5232afc6aaa7c76`.

Supabase: `CELLGEMMA_INFERENCE_URL=https://<private-approved-inference-host>/predict`, `CELLGEMMA_INFERENCE_TOKEN`, `CELLGEMMA_RESEARCH_ENABLED=false`.

`GET /health` exposes only non-identifying model availability metadata. Actual `POST /predict` requires a matching Bearer token, validates inputs and enforces a single inference at a time.

## Testing and rollback

- TypeScript: `npx tsx --test tests/cellgemma-research.test.ts`, `npm run lint`, `npm run build`, `npx deno check supabase/functions/cellgemma-research/index.ts`.
- Python: `python -m pytest cellgemma-server/test_main.py -q`. These tests use mock expressions; they do not validate model accuracy.
- Roll back immediately using `CELLGEMMA_RESEARCH_ENABLED=false` and `CELLGEMMA_ALLOW_INFERENCE=false`; revert the feature PR to remove UI/backend code if necessary. No database migration is required.
- The model checkpoint is pinned to an immutable upstream SHA. No model weights or patient data are committed to this repository.

**Known blocks**: External GPU service and HTTPS endpoint must exist; an end-to-end inference was not validated by unit tests. The workstation originally had CPU-only PyTorch installed and the repository exceeded its Git LFS transfer budget; neither is a reason to invent successful inference. Git LFS is unrelated to this feature and should be repaired separately.

References: https://deepmind.google/models/gemma/cellgemma/ · https://gemma.ai/models/cellgemma/inference/ · https://huggingface.co/google/cellgemma-e4b

## Low-cost workstation runtime (experimental)

The reference checkpoints (15.46 GB) and the Tahoe/K562 public control data were downloaded to the workstation on 2026-12-03. CUDA and standalone NF4 quantization passed, and public decoder datasets were verified. **End-to-end CellGemma inference was not verified**: on Windows 16 GB RAM the full checkpoint failed at safetensors loading with OS error 1455 (insufficient pagefile commit). A WSL2 CUDA route is supplied but must also be tested before activation. This feature deliberately remains fail-closed.

A Windows local service can run on `127.0.0.1:8317` using an isolated Python 3.12 CUDA environment and a 48-byte locally generated credential. An outbound ngrok tunnel (inspection disabled) can provide a temporary HTTPS origin; no incoming firewall rules are required. The URL can change whenever the tunnel restarts, and the PC must remain powered on. No private patient data is accepted by the inference API.

The script `cellgemma-server/start_windows.ps1` supports `-UseWSL` to start the compatible Ubuntu-24.04 WSL2 service using `cellgemma-server/start_wsl.sh`. For WSL2, install the requirements in a separate Linux virtual environment and run `cellgemma-server/verify_real_inference.py` against the two official control experiments. **Do not create** `%LOCALAPPDATA%\MedimindNexus\CellGemma\verified-model.sha` or use `-Activate` unless both genuine predictions succeed and have been reviewed. The file must contain the pinned SHA `6212145e0131d3744171739ea5232afc6aaa7c76`. The bootstrap first writes `CELLGEMMA_RESEARCH_ENABLED=false` to Supabase; it only changes the flag to true after a real CUDA model is preloaded and `/health` confirms it.

The application UI and Supabase function can be deployed without the GPU service. In this case the laboratory clearly reports inference unavailable; neither synthetic responses nor clinical recommendations are produced.

Never commit `inference.token`, `supabase-inference.env`, any model weights, patient data, or local log files. For emergency rollback set `CELLGEMMA_RESEARCH_ENABLED=false` and stop the private tunnel.
