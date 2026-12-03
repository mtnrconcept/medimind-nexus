"""Experimental CellGemma inference backend, based on Google's official notebook.

CellGemma predicts research-only cell perturbation signatures, not treatment
effects in patients. The model and decoder are pinned to a single HF revision.
No patient data or identifiers are accepted.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import threading
from contextlib import asynccontextmanager, nullcontext
from functools import lru_cache
from typing import Annotated, Literal

import numpy as np
import torch
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from huggingface_hub import hf_hub_download
from pydantic import BaseModel, ConfigDict, Field, model_validator
from safetensors.torch import load_file
from torch import nn

MODEL_ID = "google/cellgemma-e4b"
MODEL_REVISION = os.getenv("CELLGEMMA_MODEL_REVISION", "6212145e0131d3744171739ea5232afc6aaa7c76")
PROMPT_INSTRUCTION = (
    "Examine how the single-cell sample, captured in 'Source:', responds"
    " transcriptionally to the perturbation under the stated experimental"
    " conditions. You are given the dataset-wide average prediction in 'Mean"
    " Global prediction:' and you need to predict the residual from that mean"
    " to the true final expression."
)
MODEL = None
TOKENIZER = None
GENERATE_LOCK = threading.Semaphore(1)
GENE = re.compile(r"^[A-Z][A-Z0-9.-]{0,19}$")
NAME = re.compile(r"^[A-Za-z0-9 ._()+/-]{1,80}$")
SMILES = re.compile(r"^[A-Za-z0-9@+\-\[\]()=#$/\\%.:]{1,400}$")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class SmallMolecule(Strict):
    type: Literal["small_molecule"]
    target: str
    smiles: str
    concentration_um: float = Field(gt=0, le=1e6)

    @model_validator(mode="after")
    def validate_molecule(self):
        if not NAME.fullmatch(self.target) or not SMILES.fullmatch(self.smiles):
            raise ValueError("Unsupported experimental drug metadata")
        return self


class GeneKnockdown(Strict):
    type: Literal["crispr"]
    target: str

    @model_validator(mode="after")
    def validate_gene(self):
        if not GENE.fullmatch(self.target):
            raise ValueError("Invalid target gene")
        return self


class InferenceRequest(Strict):
    model: Literal["google/cellgemma-e4b"]
    dataset: Literal["tahoe", "k562"]
    control_cell_index: int = Field(ge=0, le=99)
    max_new_tokens: int = Field(ge=16, le=256)
    seed: int | None = Field(default=None, ge=0, le=2147483647)
    perturbation: SmallMolecule | GeneKnockdown

    @model_validator(mode="after")
    def validate_pair(self):
        if self.dataset == "tahoe" and not isinstance(self.perturbation, SmallMolecule):
            raise ValueError("Tahoe requires a small molecule")
        if self.dataset == "k562" and not isinstance(self.perturbation, GeneKnockdown):
            raise ValueError("K562 requires knockdown")
        return self


def load_json(name: str):
    path = hf_hub_download(MODEL_ID, name, revision=MODEL_REVISION)
    with open(path, encoding="utf-8") as file:
        return json.load(file)


class ExpressionDecoder(nn.Module):
    """Matches the exact MLP and clamp from the official CellGemma notebook."""

    def __init__(self, input_dim: int, hidden_dims: list[int]):
        super().__init__()
        self.bn0 = nn.BatchNorm1d(input_dim + 1)
        layers: list[nn.Module] = [self.bn0]
        dimension = input_dim + 1
        for hidden in hidden_dims:
            layers.extend([nn.Linear(dimension, hidden), nn.ReLU()])
            dimension = hidden
        layers.append(nn.Linear(dimension, 1))
        self.mlp = nn.Sequential(*layers)

    def forward(self, features: torch.Tensor, baseline: torch.Tensor) -> torch.Tensor:
        eps, ctrl = 1e-6, baseline.reshape(-1, 1)
        prediction = self.mlp(torch.cat([features, ctrl], dim=1))
        safe_ctrl = ctrl - torch.where(prediction >= 0, eps, -eps)
        exponent = (prediction / safe_ctrl).clamp(max=88.0)
        delta = safe_ctrl * (torch.exp(exponent) - 1.0)
        return torch.where(prediction > 0, prediction, delta) + eps


@lru_cache(maxsize=2)
def load_assay(dataset: str):
    if dataset not in ("tahoe", "k562"):
        raise ValueError("Unsupported experiment")
    controls = load_json("controls_sample.json")[dataset]
    cfg = load_json(f"decoders/{dataset}/config.json")
    decoder = ExpressionDecoder(cfg["input_dim"], cfg["hidden_dims"])
    decoder.load_state_dict(load_file(hf_hub_download(
        MODEL_ID, f"decoders/{dataset}/model.safetensors", revision=MODEL_REVISION
    )))
    means = load_json(f"decoders/{dataset}/mean_delta_global.json")
    return controls, decoder.eval(), {k.upper(): float(v) for k, v in means.items()}


def control_cell(dataset: str, index: int):
    controls, decoder, means = load_assay(dataset)
    cells, genes = controls["cells"], [g.upper() for g in controls["genes"]]
    if index >= len(cells):
        raise ValueError("Cell index outside public controls")
    expression = np.array(cells[index]["expression"], dtype=np.float32)
    if expression.shape != (len(genes),) or not np.all(np.isfinite(expression)):
        raise ValueError("Invalid public control expression vector")
    baseline = np.maximum(0.0, expression + np.array([means[g] for g in genes], dtype=np.float32))
    return genes, expression, baseline, decoder


def ranked_sentence(expr: np.ndarray, genes: list[str], top_k: int = 1000) -> str:
    ranked = [genes[i] for i in np.argsort(expr)[::-1] if expr[i] > 0]
    return " ".join(ranked[:top_k])


def build_prompt(payload: InferenceRequest, genes: list[str], expression: np.ndarray, baseline: np.ndarray) -> str:
    if isinstance(payload.perturbation, SmallMolecule):
        p = payload.perturbation
        perturbation = f"Drug name: {p.target}\nDrug SMILES: {p.smiles}\nConcentration: {p.concentration_um} uM"
    else:
        knowledge = load_json("kg_sentences.json")
        target = payload.perturbation.target
        if target not in knowledge:
            raise ValueError("Gene target not supported by CellGemma's knowledge graph")
        perturbation = f"Gene knockdown: {knowledge[target].strip()}"
    return (
        f"{PROMPT_INSTRUCTION}\n\n{perturbation}\n\n"
        f"Source: {ranked_sentence(expression, genes)}\n\n"
        f"Mean Global prediction: {ranked_sentence(baseline, genes)}\nTarget: "
    )


def _route_ple_embedding_to_cpu(model):
    """Keep Gemma 4's large per-layer embedding on CPU without moving it to GPU.

    The model weights stay offloaded with accelerate; only requested embedding
    rows travel back to CUDA. This preserves BF16 embedding arithmetic.
    """
    matches = [module for name, module in model.named_modules()
               if name.endswith("embed_tokens_per_layer")]
    if len(matches) != 1:
        raise RuntimeError("CellGemma PLE offload cannot be verified")
    module = matches[0]
    hook = getattr(module, "_hf_hook", None)
    if hook is None or not hasattr(hook, "hooks"):
        raise RuntimeError("CellGemma requires accelerate PLE offload hooks")
    cpu_hooks = 0
    for inner in hook.hooks:
        if hasattr(inner, "execution_device"):
            inner.execution_device = torch.device("cpu")
            cpu_hooks += 1
    if cpu_hooks == 0:
        raise RuntimeError("CellGemma did not install a CPU offload hook")

    hooked_forward = module.forward

    def cpu_embedding(input_ids, *args, _module=module, **kwargs):
        selected = input_ids.to(_module.weight.device)
        embeddings = nn.Embedding.forward(_module, selected)
        scale = _module.embed_scale.to(device=embeddings.device, dtype=embeddings.dtype)
        return embeddings * scale

    module._old_forward = cpu_embedding

    def gather_on_cpu(input_ids, *args, _hooked=hooked_forward, **kwargs):
        return _hooked(input_ids.to("cpu"), *args, **kwargs).to(
            "cuda:0", non_blocking=True
        )

    module.forward = gather_on_cpu


def load_model():
    global MODEL, TOKENIZER
    if MODEL is not None:
        return MODEL, TOKENIZER
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU is required for CellGemma inference")
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    offload_dir = os.getenv(
        "CELLGEMMA_OFFLOAD_DIR",
        os.path.join(os.path.expanduser("~"), "medimind-cellgemma", "offload"),
    )
    os.makedirs(offload_dir, exist_ok=True)
    tokenizer = AutoTokenizer.from_pretrained(
        MODEL_ID, revision=MODEL_REVISION, trust_remote_code=False
    )
    model = AutoModelForCausalLM.from_pretrained(
        MODEL_ID,
        revision=MODEL_REVISION,
        device_map={"model.embed_tokens_per_layer": "cpu", "": 0},
        offload_folder=offload_dir,
        offload_state_dict=True,
        low_cpu_mem_usage=True,
        dtype=torch.bfloat16,
        quantization_config=BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.bfloat16,
            bnb_4bit_use_double_quant=True,
            llm_int8_enable_fp32_cpu_offload=True,
        ),
        trust_remote_code=False,
    ).eval()
    _route_ple_embedding_to_cpu(model)
    TOKENIZER = tokenizer
    MODEL = model
    return MODEL, TOKENIZER


def generate(prompt: str, max_new_tokens: int, seed: int | None = None) -> str:
    model, tokenizer = load_model()
    tokens = tokenizer(
        f"<bos><|turn>user\n{prompt}<turn|>\n<|turn>model\n",
        return_tensors="pt", add_special_tokens=False,
    ).to(model.device)
    eot_id = tokenizer.convert_tokens_to_ids("<turn|>")
    rng = torch.random.fork_rng(devices=[0]) if seed is not None else nullcontext()
    with rng, torch.inference_mode():
        if seed is not None:
            torch.random.default_generator.manual_seed(seed)
            torch.cuda.manual_seed(seed)
        output = model.generate(
            **tokens,
            max_new_tokens=max_new_tokens,
            do_sample=True,
            temperature=0.7,
            pad_token_id=tokenizer.pad_token_id,
            eos_token_id=[tokenizer.eos_token_id, eot_id],
        )
    return tokenizer.decode(output[0, tokens["input_ids"].shape[1]:], skip_special_tokens=True).strip()


def reconstruct(text: str, genes: list[str], expression: np.ndarray,
                baseline: np.ndarray, decoder: ExpressionDecoder, *, panel: list[str] | None = None):
    lookup = {name: index for index, name in enumerate(genes)}
    tokens = text.split()
    up = [token[1:].upper() for token in tokens if token.startswith("+")]
    down = [token[1:].upper() for token in tokens if token.startswith("-")]
    up = list(dict.fromkeys(g for g in up if g in lookup))
    down = list(dict.fromkeys(g for g in down if g in lookup and g not in up))
    if not up and not down:
        raise ValueError("CellGemma produced no recognized differential genes")
    features, controls, indices = [], [], []
    for is_up, gene_list in ((1.0, up), (0.0, down)):
        for rank, gene in enumerate(gene_list):
            idx = lookup[gene]
            features.append([is_up, float(rank), float(len(up)), float(len(down))] + [0.0] * 7 + [1.0])
            controls.append(baseline[idx])
            indices.append(idx)
    with torch.inference_mode():
        deltas = decoder(
            torch.tensor(features, dtype=torch.float32),
            torch.tensor(controls, dtype=torch.float32),
        ).cpu().numpy().flatten()
    residual = np.zeros_like(baseline)
    residual[indices] = deltas
    predicted = baseline + residual
    delta = predicted - expression
    ordered = [lookup[name] for name in panel] if panel is not None else sorted(indices, key=lambda i: abs(float(delta[i])), reverse=True)[:25]
    changes = [
        {
            "gene": genes[idx],
            "predicted_expression": float(max(0.0, predicted[idx])),
            "predicted_change": float(delta[idx]),
        }
        for idx in ordered
    ]
    if panel is not None:
        for row, idx in zip(changes, ordered):
            row["mean_change"] = float(baseline[idx] - expression[idx])
    return ["+" + g for g in up] + ["-" + g for g in down], changes


def optional_preload():
    """Load research weights in the serving process, but never activate the HTTP gateway."""
    if os.getenv("CELLGEMMA_ALLOW_INFERENCE") != "true" or os.getenv("CELLGEMMA_PRELOAD") != "true":
        return

    def warm():
        try:
            load_model()
        except Exception as exc:
            # Do not include prompts, identifiers or secrets in server logs.
            print("CellGemma startup failed:", type(exc).__name__, flush=True)

    threading.Thread(target=warm, daemon=True, name="cellgemma-preload").start()


@asynccontextmanager
async def app_lifespan(_app: FastAPI):
    from lab_api import research, worker
    optional_preload()
    worker.start()
    research.start()
    try:
        yield
    finally:
        worker.close()
        research.close()


app = FastAPI(
    title="CellGemma isolated research inference",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=app_lifespan,
)


from lab_api import router as campaign_router

app.include_router(campaign_router)


@app.middleware("http")
async def protect_public_inference(request: Request, call_next):
    """Reject anonymous traffic and oversized bodies before Pydantic parses them."""
    if request.method == "POST" and request.url.path == "/predict":
        key = os.getenv("CELLGEMMA_INFERENCE_TOKEN", "")
        supplied = request.headers.get("authorization", "")
        if not key or not hmac.compare_digest(supplied, "Bearer " + key):
            return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
        length = request.headers.get("content-length")
        if length is not None:
            try:
                if int(length) > 4096 or int(length) < 0:
                    return JSONResponse(status_code=413, content={"detail": "Payload too large"})
            except ValueError:
                return JSONResponse(status_code=400, content={"detail": "Invalid length"})
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > 4096:
                return JSONResponse(status_code=413, content={"detail": "Payload too large"})
            body.extend(chunk)
        request._body = bytes(body)
    return await call_next(request)


@app.get("/health")
def health():
    from lab_runtime import versions
    return {
        "supports_seed": True,
        "runtime": {**versions(), "cuda": torch.version.cuda, "device": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None},
        "model": MODEL_ID,
        "revision": MODEL_REVISION,
        "gpu_available": torch.cuda.is_available(),
        "loaded": MODEL is not None,
        "enabled": os.getenv("CELLGEMMA_ALLOW_INFERENCE") == "true",
    }


@app.post("/predict")
def predict(payload: InferenceRequest, authorization: Annotated[str | None, Header()] = None):
    key = os.getenv("CELLGEMMA_INFERENCE_TOKEN", "")
    if not key or not authorization or not hmac.compare_digest(authorization, "Bearer " + key):
        raise HTTPException(401, "Unauthorized")
    if os.getenv("CELLGEMMA_ALLOW_INFERENCE") != "true":
        raise HTTPException(503, "Research inference disabled")
    if not GENERATE_LOCK.acquire(blocking=False):
        raise HTTPException(429, "GPU busy")
    try:
        genes, expression, baseline, decoder = control_cell(payload.dataset, payload.control_cell_index)
        prompt = build_prompt(payload, genes, expression, baseline)
        answer = generate(prompt, payload.max_new_tokens, payload.seed)
        residual_genes, expression_changes = reconstruct(answer, genes, expression, baseline, decoder)
        return {
            "model": MODEL_ID,
            "dataset": payload.dataset,
            "residual_genes": residual_genes,
            "revision": MODEL_REVISION,
            "generation_seed": payload.seed,
            "expression_changes": expression_changes,
            "quantized_4bit": True,
            "research_only": True,
            "evidence_level": "computational_hypothesis",
        }
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    except Exception:
        # Clinical data and raw prompts never enter logs or error responses.
        raise HTTPException(503, "CellGemma model or reference data unavailable") from None
    finally:
        GENERATE_LOCK.release()
