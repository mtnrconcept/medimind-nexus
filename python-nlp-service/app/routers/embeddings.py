"""
Embeddings Router
Generates vector embeddings using sentence-transformers
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import List
import numpy as np

router = APIRouter()

# Load model on startup (lightweight model for speed)
model = None

def get_model():
    global model
    if model is None:
        from sentence_transformers import SentenceTransformer
        print("📦 Loading sentence-transformers model...")
        model = SentenceTransformer('all-MiniLM-L6-v2')
        print("✅ Embeddings model loaded")
    return model


def _validate_similarity_input(queries: List[str], candidates: List[str], top_k: int) -> None:
    if not queries or any(not isinstance(value, str) or not value.strip() for value in queries):
        raise HTTPException(status_code=400, detail="At least one non-empty query is required")
    if not candidates or any(not isinstance(value, str) or not value.strip() for value in candidates):
        raise HTTPException(status_code=400, detail="At least one non-empty candidate is required")
    if not isinstance(top_k, int) or isinstance(top_k, bool) or top_k < 1:
        raise HTTPException(status_code=400, detail="top_k must be a positive integer")


def _cosine_similarity_matrix(query_embeddings, candidate_embeddings):
    try:
        queries = np.asarray(query_embeddings, dtype=float)
        candidates = np.asarray(candidate_embeddings, dtype=float)
    except (TypeError, ValueError) as error:
        raise HTTPException(status_code=502, detail="Embedding model returned invalid vector values") from error
    if queries.ndim != 2 or candidates.ndim != 2 or queries.shape[1] != candidates.shape[1]:
        raise HTTPException(status_code=502, detail="Embedding model returned incompatible vector dimensions")
    if not np.isfinite(queries).all() or not np.isfinite(candidates).all():
        raise HTTPException(status_code=502, detail="Embedding model returned non-finite values")
    products = np.dot(queries, candidates.T)
    denominators = np.outer(np.linalg.norm(queries, axis=1), np.linalg.norm(candidates, axis=1))
    similarities = np.zeros_like(products, dtype=float)
    np.divide(products, denominators, out=similarities, where=denominators > 0)
    return np.clip(similarities, -1.0, 1.0)


def _rank_indices(scores, top_k: int):
    return np.argsort(-scores, kind="stable")[:min(top_k, len(scores))]

class TextsInput(BaseModel):
    texts: List[str]
    
class EmbeddingResponse(BaseModel):
    embeddings: List[List[float]]
    dimension: int

class SimilarityInput(BaseModel):
    query: str
    candidates: List[str]
    top_k: int = 5

class SimilarityResult(BaseModel):
    text: str
    score: float
    index: int

class SimilarityResponse(BaseModel):
    results: List[SimilarityResult]

@router.post("/", response_model=EmbeddingResponse)
async def create_embeddings(input: TextsInput):
    """
    Generate embeddings for a list of texts.
    Returns 384-dimensional vectors (MiniLM).
    """
    if not input.texts:
        raise HTTPException(status_code=400, detail="No texts provided")
    
    model = get_model()
    
    # Generate embeddings
    embeddings = model.encode(input.texts, convert_to_numpy=True)
    
    # Convert to list for JSON serialization
    embeddings_list = embeddings.tolist()
    
    return EmbeddingResponse(
        embeddings=embeddings_list,
        dimension=len(embeddings_list[0]) if embeddings_list else 0
    )

@router.post("/similarity", response_model=SimilarityResponse)
async def compute_similarity(input: SimilarityInput):
    """
    Find most similar texts to a query.
    Useful for semantic search.
    """
    _validate_similarity_input([input.query], input.candidates, input.top_k)
    
    model = get_model()
    
    # Encode query and candidates
    query_embedding = model.encode([input.query], convert_to_numpy=True)[0]
    candidate_embeddings = model.encode(input.candidates, convert_to_numpy=True)
    
    similarities = _cosine_similarity_matrix([query_embedding], candidate_embeddings)[0]
    
    # Get top-k results
    top_indices = _rank_indices(similarities, input.top_k)
    
    results = [
        SimilarityResult(
            text=input.candidates[idx],
            score=float(similarities[idx]),
            index=int(idx)
        )
        for idx in top_indices
    ]
    
    return SimilarityResponse(results=results)

@router.post("/batch-similarity")
async def batch_similarity(queries: List[str], candidates: List[str], top_k: int = 3):
    """
    Compute similarity for multiple queries at once.
    """
    _validate_similarity_input(queries, candidates, top_k)
    model = get_model()
    
    query_embeddings = model.encode(queries, convert_to_numpy=True)
    candidate_embeddings = model.encode(candidates, convert_to_numpy=True)
    
    similarities = _cosine_similarity_matrix(query_embeddings, candidate_embeddings)
    
    results = []
    for i, query in enumerate(queries):
        top_indices = _rank_indices(similarities[i], top_k)
        results.append({
            "query": query,
            "matches": [
                {"text": candidates[idx], "score": float(similarities[i][idx]), "index": int(idx)}
                for idx in top_indices
            ]
        })
    
    return results
