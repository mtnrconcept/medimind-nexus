"""
Entity and Relation Extraction Router
Uses scispaCy for biomedical NER
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import List, Optional
import re
import unicodedata

router = APIRouter()
RELATION_MODEL_ERROR = (
    "The loaded NLP model does not provide the CHEMICAL and DISEASE labels "
    "required for clinical relation extraction"
)

# Pydantic models
class TextInput(BaseModel):
    text: str
    
class BatchTextInput(BaseModel):
    texts: List[str]

class Entity(BaseModel):
    text: str
    type: str
    start: int
    end: int
    confidence: float
    umls_cui: Optional[str] = None

class Relation(BaseModel):
    subject: str
    predicate: str
    object: str
    confidence: float
    evidence_text: str

class ExtractionResponse(BaseModel):
    entities: List[Entity]
    entity_count: int

class RelationResponse(BaseModel):
    relations: List[Relation]
    
class FullExtractionResponse(BaseModel):
    entities: List[Entity]
    relations: List[Relation]
    evidence_level: str
    summary: dict

# Entity type mapping for biomedical domain
ENTITY_TYPE_MAP = {
    "CHEMICAL": "DRUG",
    "DISEASE": "DISEASE", 
    "GENE_OR_GENE_PRODUCT": "GENE",
    "ORGANISM": "ORGANISM",
    "CELL_TYPE": "CELL_TYPE",
    "CELL_LINE": "CELL_LINE",
    "DNA": "GENE",
    "RNA": "GENE",
    "PROTEIN": "PROTEIN",
    "AMINO_ACID": "MOLECULE",
    "SIMPLE_CHEMICAL": "MOLECULE"
}

def get_nlp():
    """Get the global NLP model"""
    from app.main import nlp
    if nlp is None:
        raise HTTPException(status_code=503, detail="NLP model not loaded")
    return nlp


RELATION_PATTERNS = (
    (re.compile(r"\b(?:treat(?:s|ed|ing)?|therap(?:y|ies|eutic)|trait(?:e|es|ent|er|ement|ements)|therap(?:ie|ies|eutique))\b"), "TREATS", 0.8),
    (re.compile(r"\b(?:inhibit(?:s|ed|ing)?|block(?:s|ed|ing)?|suppress(?:es|ed|ing)?|inhib(?:e|er|ee|ees|es)|bloqu(?:e|er|ee))\b"), "INHIBITS", 0.75),
    (re.compile(r"\b(?:activate(?:s|d|ing)?|stimulate(?:s|d|ing)?|induce(?:s|d|ing)?|activ(?:e|er|ee)|stimul(?:e|er|ee)|indui(?:t|re|sent))\b"), "ACTIVATES", 0.75),
    (re.compile(r"\b(?:associate(?:s|d|ing)?|correlate(?:s|d|ing)?|link(?:s|ed|ing)?|associ(?:e|er|ee)|correl(?:e|er|ee)|liee?s?)\b"), "ASSOCIATED_WITH", 0.65),
    (re.compile(r"\b(?:cause(?:s|d|ing)?|lead(?:s|ing)?\s+to|result(?:s|ed|ing)?\s+in|caus(?:e|er|ee)|entrain(?:e|er|ee)|provoqu(?:e|er|ee))\b"), "CAUSES", 0.7),
    (re.compile(r"\b(?:reduce(?:s|d|ing)?|decrease(?:s|d|ing)?|lower(?:s|ed|ing)?|redui(?:t|re|sent)|diminu(?:e|er|ee)|abaiss(?:e|er|ee))\b"), "REDUCES", 0.75),
    (re.compile(r"\b(?:increase(?:s|d|ing)?|elevate(?:s|d|ing)?|raise(?:s|d|ing)?|augment(?:e|er|ee)|elev(?:e|er|ee))\b"), "INCREASES", 0.75),
)
CLAUSE_BREAK = re.compile(r"[;.!?\n]|\b(?:whereas|however|but|mais|tandis\s+que|alors\s+que)\b")
NEGATION = re.compile(
    r"\b(?:not|no|never|without|cannot|fails?\s+to|failed\s+to|ne|pas|jamais|sans|aucun|aucune)\b|(?:n|can|doesn|didn)['’]t?\b",
)


def _entity_type(entity) -> str:
    return ENTITY_TYPE_MAP.get(entity.label_, entity.label_)


def relation_model_ready(nlp, doc=None) -> bool:
    """Return whether the active NER can type both sides of TREATS safely."""
    labels = []
    try:
        labels = list(nlp.get_pipe("ner").labels)
    except (AttributeError, KeyError, ValueError):
        if doc is not None:
            labels = [entity.label_ for entity in doc.ents]
    mapped = {ENTITY_TYPE_MAP.get(label, label) for label in labels}
    return "DISEASE" in mapped and bool({"DRUG", "MOLECULE"} & mapped)


def _require_relation_model(nlp, doc) -> None:
    if not relation_model_ready(nlp, doc):
        raise HTTPException(status_code=503, detail=RELATION_MODEL_ERROR)


def _normalized(value: str) -> str:
    return "".join(character for character in unicodedata.normalize("NFKD", value.lower())
                   if not unicodedata.combining(character))


def _relation_endpoints(first, second, predicate: str):
    if predicate != "TREATS":
        return first, second
    first_type, second_type = _entity_type(first), _entity_type(second)
    medicine_types = {"DRUG", "MOLECULE"}
    if first_type in medicine_types and second_type == "DISEASE":
        return first, second
    if second_type in medicine_types and first_type == "DISEASE":
        return second, first
    return None


def _extract_document_relations(doc, source_text: str) -> List[Relation]:
    """Conservative pair extraction shared by both relation endpoints.

    Provider NER determines the entities. This layer only retains an explicit,
    non-negated indicator between two entities in the same clause. It does not
    turn sentence-level co-occurrence into a clinical relation.
    """
    relations = []
    entities = list(doc.ents)
    for index, first in enumerate(entities):
        for second in entities[index + 1:]:
            if first.sent != second.sent:
                continue
            left, right = sorted((first, second), key=lambda entity: entity.start_char)
            between = source_text[left.end_char:right.start_char]
            normalized_between = _normalized(between)
            if not normalized_between.strip() or CLAUSE_BREAK.search(normalized_between):
                continue
            matches = []
            for pattern, predicate, confidence in RELATION_PATTERNS:
                matches.extend((match.start(), match.end(), predicate, confidence)
                               for match in pattern.finditer(normalized_between))
            if not matches:
                continue
            start, _, predicate, confidence = max(matches, key=lambda item: item[0])
            scope_start = max(0, start - 48)
            if NEGATION.search(normalized_between[scope_start:start]):
                continue
            endpoints = _relation_endpoints(first, second, predicate)
            if endpoints is None:
                continue
            subject, object_ = endpoints
            relations.append(Relation(
                subject=subject.text,
                predicate=predicate,
                object=object_.text,
                confidence=confidence,
                evidence_text=first.sent.text[:200],
            ))
    return relations

@router.post("/entities", response_model=ExtractionResponse)
async def extract_entities(input: TextInput):
    """
    Extract biomedical entities from text using scispaCy.
    Returns entities with types, positions, and confidence scores.
    """
    nlp = get_nlp()
    doc = nlp(input.text)
    
    entities = []
    for ent in doc.ents:
        entity_type = ENTITY_TYPE_MAP.get(ent.label_, ent.label_)
        
        # Get UMLS linking if available
        umls_cui = None
        confidence = 0.75  # Default confidence
        
        if hasattr(ent._, 'kb_ents') and ent._.kb_ents:
            umls_cui = ent._.kb_ents[0][0]
            confidence = min(ent._.kb_ents[0][1], 1.0)
        
        entities.append(Entity(
            text=ent.text,
            type=entity_type,
            start=ent.start_char,
            end=ent.end_char,
            confidence=confidence,
            umls_cui=umls_cui
        ))
    
    return ExtractionResponse(
        entities=entities,
        entity_count=len(entities)
    )

@router.post("/batch", response_model=List[ExtractionResponse])
async def extract_entities_batch(input: BatchTextInput):
    """
    Extract entities from multiple texts at once.
    More efficient for processing many abstracts.
    """
    nlp = get_nlp()
    results = []
    
    for doc in nlp.pipe(input.texts, batch_size=50):
        entities = []
        for ent in doc.ents:
            entity_type = ENTITY_TYPE_MAP.get(ent.label_, ent.label_)
            umls_cui = None
            confidence = 0.75
            
            if hasattr(ent._, 'kb_ents') and ent._.kb_ents:
                umls_cui = ent._.kb_ents[0][0]
                confidence = min(ent._.kb_ents[0][1], 1.0)
            
            entities.append(Entity(
                text=ent.text,
                type=entity_type,
                start=ent.start_char,
                end=ent.end_char,
                confidence=confidence,
                umls_cui=umls_cui
            ))
        
        results.append(ExtractionResponse(
            entities=entities,
            entity_count=len(entities)
        ))
    
    return results

@router.post("/relations", response_model=RelationResponse)
async def extract_relations(input: TextInput):
    """
    Extract relations between entities.
    Uses dependency parsing + heuristics for biomedical relations.
    """
    nlp = get_nlp()
    doc = nlp(input.text)
    _require_relation_model(nlp, doc)
    
    return RelationResponse(relations=_extract_document_relations(doc, input.text))

@router.post("/full", response_model=FullExtractionResponse)
async def extract_full(input: TextInput):
    """
    Full extraction: entities + relations + evidence level classification.
    Matches the current knowledge-extractor output format.
    """
    nlp = get_nlp()
    doc = nlp(input.text)
    _require_relation_model(nlp, doc)
    
    # Extract entities
    entities = []
    for ent in doc.ents:
        entity_type = ENTITY_TYPE_MAP.get(ent.label_, ent.label_)
        umls_cui = None
        confidence = 0.75
        
        if hasattr(ent._, 'kb_ents') and ent._.kb_ents:
            umls_cui = ent._.kb_ents[0][0]
            confidence = min(ent._.kb_ents[0][1], 1.0)
        
        entities.append(Entity(
            text=ent.text,
            type=entity_type,
            start=ent.start_char,
            end=ent.end_char,
            confidence=confidence,
            umls_cui=umls_cui
        ))
    
    # The full and relation-only formats share one conservative contract.
    relations = _extract_document_relations(doc, input.text)
    
    # Evidence level classification
    text_lower = input.text.lower()
    if any(w in text_lower for w in ['meta-analysis', 'systematic review', 'cochrane']):
        evidence_level = 'meta_analysis'
    elif any(w in text_lower for w in ['randomized', 'rct', 'clinical trial', 'double-blind']):
        evidence_level = 'clinical'
    elif any(w in text_lower for w in ['mouse', 'mice', 'rat', 'animal model', 'in vivo']):
        evidence_level = 'in_vivo'
    elif any(w in text_lower for w in ['cell line', 'in vitro', 'culture']):
        evidence_level = 'in_vitro'
    else:
        evidence_level = 'unknown'
    
    # Summary
    entity_counts = {}
    for e in entities:
        entity_counts[e.type] = entity_counts.get(e.type, 0) + 1
    
    relation_counts = {}
    for r in relations:
        relation_counts[r.predicate] = relation_counts.get(r.predicate, 0) + 1
    
    return FullExtractionResponse(
        entities=entities,
        relations=relations,
        evidence_level=evidence_level,
        summary={
            "entity_counts": entity_counts,
            "relation_counts": relation_counts,
            "total_entities": len(entities),
            "total_relations": len(relations)
        }
    )
