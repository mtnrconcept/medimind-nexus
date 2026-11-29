# Medimind clinical brain

This document defines the runtime contract for AI-assisted clinical tools in Medimind.

## Principle

The LLM is not the source of truth. It synthesizes evidence that must first come from deterministic data:

1. Normalize medical names and identifiers when available.
2. Query internal structured data first: pathologies, symptoms, treatments, medications, contraindications, side effects and cached links.
3. Retrieve external evidence only as supporting context, currently PubMed through the Edge Function.
4. Rank the response by clinical risk before choosing the model and reasoning effort.
5. Generate a JSON answer with uncertainty, warnings, recommendations and citations/sources where available.
6. Attach a safety assessment so the frontend can display human-validation requirements.

## Model routing

The shared modules are:

- `supabase/functions/_shared/clinical-brain.ts`: risk detection, task profiling, model routing and safety contract.
- `supabase/functions/_shared/ai-client.ts`: clinical routing for direct, streamed and background generation.

Default routing:

- `simple_lookup` at low risk uses `gpt-6-luna` with low reasoning. Explicit bounded pair research also uses Luna and requires final review.
- `official_label_summary`, `known_interaction`, `treatment_general`: standard clinical model (`gpt-6.1-sol` by default), medium/high reasoning.
- `suspected_interaction`: standard clinical model, medium/high reasoning based on evidence and risk.
- `polypharmacy`, `treatment_complex`, `final_safety_review`, critical risk or dense graph: the configured clinical review route. The default `gpt-5.6-sol` uses high reasoning. Direct calls have a 120-second transport ceiling.

Any clinical prompt routed through the shared AI client receives the clinical safety contract unless the caller passes `skipClinicalBrain: true`. Callers can improve routing with `clinicalTask`, `clinicalInput`, `clinicalRiskAssessment`, `elementCount`, `hasExternalEvidence` and `enforceClinicalContract`.

Environment overrides:

- `OPENAI_CLINICAL_SIMPLE_MODEL`
- `OPENAI_CLINICAL_STANDARD_MODEL`
- `OPENAI_CLINICAL_CRITICAL_MODEL`
- `OPENAI_CLINICAL_FINAL_REVIEW_MODEL`
- `OPENAI_MODEL` supplies a transport default when no route or caller selects a model.

Both the Edge client and the Python research service read `OPENAI_API_KEY` server-side. The Python service has its own model configuration. See the [tool inventory and evaluation results](ai-tool-evaluation.md).

## Risk flags

The first pass detects:

- high-risk medications: anticoagulants, opioids, benzodiazepines, antiarrhythmics, lithium, methotrexate, insulin, sulfonylureas, immunosuppressants, antiepileptics.
- vulnerable contexts: pregnancy, breastfeeding, child/pediatric, elderly, renal/hepatic impairment, dialysis, immunosuppression.
- critical contexts: anaphylaxis, bleeding, overdose, sepsis, shock, arrhythmia/QT risk, respiratory depression, severe cytopenia.
- dense graph or polypharmacy.

High and critical risk always require human validation. Critical risk or dense/polypharmacy cases require a second-pass style warning in the returned payload.

## Evaluation

Run:

```bash
npm run clinical-brain:audit
```

The current audit verifies:

- low-risk lookup stays cheap and does not require validation.
- critical polypharmacy routes to the strongest configured model.
- vulnerable and critical contexts are detected.
- the safety contract contains source-of-truth, human-validation and no-prescription rules.

The next dataset should add 500 to 2000 evaluated clinical cases and track:

- recall on severe interactions.
- precision on returned links.
- hallucination rate.
- citation/source quality.
- ability to say "unknown" or "insufficient evidence".
- escalation correctness.
- severity consistency.
