/** CellGemma is a research simulation, never a clinical decision support output. */
export const CELLGEMMA_MODEL = 'google/cellgemma-e4b' as const;
export const RESEARCH_WARNING = 'Simulation de recherche uniquement. Predictions non validees pour un diagnostic, un dosage ou une decision therapeutique.';
export type CellGemmaInput = {
  dataset: 'tahoe' | 'k562';
  control_cell_index: number;
  perturbation:
    | { type: 'small_molecule'; target: string; smiles: string; concentration_um: number }
    | { type: 'crispr'; target: string };
  max_new_tokens: number;
};
export type ExpressionChange = {
  gene: string;
  predicted_expression: number;
  predicted_change: number;
};
export type CellGemmaResult = {
  model: typeof CELLGEMMA_MODEL;
  dataset: CellGemmaInput['dataset'];
  residual_genes: string[];
  expression_changes: ExpressionChange[];
  quantized_4bit: boolean;
  research_only: true;
  evidence_level: 'computational_hypothesis';
  revision: string | null;
  generation_seed: number | null;
  warning: string;
};
const plain = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const fields = (v: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(v).every(k => allowed.includes(k));
const gene = /^[A-Z][A-Z0-9.-]{0,19}$/;
const signedGene = /^[+-][A-Z][A-Z0-9.-]{0,19}$/;
const name = /^[A-Za-z0-9 ._()+\/-]{1,80}$/;
const smiles = /^[A-Za-z0-9@+\-\[\]()=#$/\\%.:]{1,400}$/;
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

export function parseCellGemmaInput(value: unknown): CellGemmaInput {
  if (!plain(value) || !fields(value, ['dataset', 'control_cell_index', 'perturbation', 'max_new_tokens']))
    throw new Error('Unexpected or identifying research input');
  if (value.dataset !== 'tahoe' && value.dataset !== 'k562') throw new Error('Unsupported dataset');
  if (!Number.isInteger(value.control_cell_index) || Number(value.control_cell_index) < 0 || Number(value.control_cell_index) > 99)
    throw new Error('Invalid control cell index');
  if (!plain(value.perturbation)) throw new Error('Invalid perturbation');
  const p = value.perturbation;
  if (value.dataset === 'tahoe') {
    if (!fields(p, ['type', 'target', 'smiles', 'concentration_um']) || p.type !== 'small_molecule'
      || typeof p.target !== 'string' || !name.test(p.target)
      || typeof p.smiles !== 'string' || !smiles.test(p.smiles)
      || !finite(p.concentration_um) || Number(p.concentration_um) <= 0 || Number(p.concentration_um) > 1e6)
      throw new Error('Invalid small molecule perturbation');
  } else {
    if (!fields(p, ['type', 'target']) || p.type !== 'crispr'
      || typeof p.target !== 'string' || !gene.test(p.target))
      throw new Error('Invalid knockdown perturbation');
  }
  if (!Number.isInteger(value.max_new_tokens) || Number(value.max_new_tokens) < 16 || Number(value.max_new_tokens) > 256)
    throw new Error('Invalid generation limit');
  return value as CellGemmaInput;
}

export function parseCellGemmaResult(raw: unknown, input: CellGemmaInput): CellGemmaResult {
  if (!plain(raw) || raw.model !== CELLGEMMA_MODEL || raw.dataset !== input.dataset
    || !Array.isArray(raw.residual_genes) || !raw.residual_genes.length || raw.residual_genes.length > 1024
    || !raw.residual_genes.every(v => typeof v === 'string' && signedGene.test(v))
    || new Set(raw.residual_genes).size !== raw.residual_genes.length
    || !Array.isArray(raw.expression_changes) || raw.expression_changes.length > 25
    || typeof raw.quantized_4bit !== 'boolean') throw new Error('Invalid inference response');
  const changes: ExpressionChange[] = raw.expression_changes.map((value: unknown) => {
    if (!plain(value) || typeof value.gene !== 'string' || !gene.test(value.gene)
      || !finite(value.predicted_expression) || Number(value.predicted_expression) < 0
      || !finite(value.predicted_change)) throw new Error('Invalid expression value');
    return { gene: value.gene, predicted_expression: value.predicted_expression as number,
      predicted_change: value.predicted_change as number };
  });
  return { model: CELLGEMMA_MODEL, dataset: input.dataset, residual_genes: raw.residual_genes,
    revision: typeof raw.revision === 'string' && /^[a-f0-9]{40}$/.test(raw.revision) ? raw.revision : null,
    generation_seed: Number.isSafeInteger(raw.generation_seed) ? Number(raw.generation_seed) : null,
    expression_changes: changes, quantized_4bit: raw.quantized_4bit as boolean,
    research_only: true, evidence_level: 'computational_hypothesis', warning: RESEARCH_WARNING };
}