# CellGemma integration (research only)

CellGemma from Google DeepMind (released December 1, 2026) is a non-conversational model designed to predict perturbation-specific gene-expression changes, **not** a diagnostic or prescribing assistant. Model: https://huggingface.co/google/cellgemma-e4b ; docs: https://gemma.ai/models/cellgemma/inference/ .

## Architecture

MediMind authenticated user -> Supabase Edge Function `cellgemma-research` -> HTTPS inference server with CellGemma E4B + dataset-specific expression decoder.

The Edge Function is disabled unless explicitly configured. It only accepts non-identifying ranked source genes (up to 1,000), a ranked signed dataset-wide mean-shift prediction and experiment/perturbation metadata. It never retrieves or transmits patients from the MediMind database. Outputs are residual ranked signed genes, tagged `computational_hypothesis`. No therapeutic advice is produced.

## Configuration

Deploy a **separate GPU inference service** using Google’s official Hugging Face/Transformers implementation and the decoder matching the requested dataset. Expected server interface:

POST /predict, Bearer token
Request: `{"model":"google/cellgemma-e4b","dataset":"tahoe","perturbation":{"type":"small_molecule","target":"rapamycin","smiles":"CCO","concentration":"1 uM"},"source_genes":["ACTB","GAPDH"],"mean_global_prediction":["+STAT1","-MYC"]}`
Response: `{"model":"google/cellgemma-e4b","dataset":"tahoe","residual_genes":["+STAT1","-MYC"]}`

The example data above is schematic, NOT a validated inference. The GPU service must construct the official prompt, run the actual model weights, apply the appropriate assay-specific decoder if quantitative expression is needed, and preserve provenance. It must not fabricate predictions. This repository does **not** provide or deploy GPU weights or an inference server.

Configure Supabase secrets: `CELLGEMMA_INFERENCE_URL` (absolute HTTPS server URL), `CELLGEMMA_INFERENCE_TOKEN` (server-side Bearer secret), `CELLGEMMA_RESEARCH_ENABLED=true`. Set `CELLGEMMA_RESEARCH_ENABLED=false` to disable immediately. Deploy the function with JWT verification enabled. Never put the token in frontend environment variables.

## Limitations / rollout

- The assay-specific decoder and global mean shift must match the dataset. A random gene list, a medicine name, or a clinical record alone is **not** a valid prediction input.
- No output goes to diagnostic, treatment or clinical risk scores automatically; prospective validation by qualified researchers is required.
- A workstation GPU may be sufficient; Google estimates roughly 18 GB VRAM at bfloat16. Benchmark actual GPU capacity before procurement.
- The HTTP boundary is a documented adapter, not a claim that inference has been activated.
- Verify GPU inference with controlled public assay examples, then authorization, rejection cases, failure modes, data retention, and reproducibility before enabling research use.
- Roll back by disabling the feature flag and reverting this change.

References: https://gemma.ai/models/cellgemma/model-card/ ; https://gemma.ai/models/cellgemma/inference/ .
