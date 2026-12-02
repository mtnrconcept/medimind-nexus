/** Research-only CellGemma E4B adapter. Never infer treatment efficacy from these outputs. */
export const CELLGEMMA_MODEL = 'google/cellgemma-e4b';
export const RESEARCH_WARNING = 'Prediction de recherche in silico, non validée pour le diagnostic, la prescription ou une décision thérapeutique.';
export type CellGemmaInput = {
  dataset: 'tahoe' | 'l1000' | 'emeraldbay' | 'sciplex' | 'nadig' | 'replogle' | 'vcc' | 'norman' | 'parse' | 'dong' | 'tisch';
  perturbation: { type: 'small_molecule' | 'crispr' | 'cytokine' | 'clinical'; target: string; smiles?: string; concentration?: string };
  source_genes: string[];
  mean_global_prediction: string[];
};
export type CellGemmaResult = {
  model: typeof CELLGEMMA_MODEL;
  dataset: CellGemmaInput['dataset'];
  residual_genes: string[];
  research_only: true;
  evidence_level: 'computational_hypothesis';
  warning: string;
};
const gene = /^[+-]?[A-Za-z][A-Za-z0-9.-]{0,29}$/;
const datasets = new Set(['tahoe','l1000','emeraldbay','sciplex','nadig','replogle','vcc','norman','parse','dong','tisch']);
const kinds = new Set(['small_molecule','crispr','cytokine','clinical']);
const restricted = /(?:patient|person|name|birth|email|phone|address|medical_record|diagnos|clinical_note|patient_id|user_id|subject_id)/i;
const plain = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
function onlyKeys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => restricted.test(key) || !allowed.includes(key))) throw new Error('Unexpected or patient-identifying field');
}
function validGenes(value: unknown, signed = false): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 1000
    && value.every(v => typeof v === 'string' && gene.test(v) && (signed ? /^[+-]/.test(v) : !/^[+-]/.test(v)))
    && new Set(value).size === value.length;
}
export function parseCellGemmaInput(value: unknown): CellGemmaInput {
  if (!plain(value)) throw new Error('Invalid CellGemma payload');
  onlyKeys(value, ['dataset','perturbation','source_genes','mean_global_prediction']);
  if (!datasets.has(value.dataset as string)) throw new Error('Unsupported decoder dataset');
  if (!plain(value.perturbation)) throw new Error('Invalid perturbation');
  onlyKeys(value.perturbation, ['type','target','smiles','concentration']);
  const p = value.perturbation;
  if (!kinds.has(p.type as string) || typeof p.target !== 'string' || p.target.length < 1 || p.target.length > 120
    || /[\n\r<>]/.test(p.target)) throw new Error('Invalid perturbation target');
  if (p.smiles !== undefined && (typeof p.smiles !== 'string' || p.smiles.length > 400 || /[\r\n<>]/.test(p.smiles))) throw new Error('Invalid SMILES');
  if (p.concentration !== undefined && (typeof p.concentration !== 'string' || p.concentration.length > 80 || /[\r\n<>]/.test(p.concentration))) throw new Error('Invalid concentration');
  if (!validGenes(value.source_genes) || !validGenes(value.mean_global_prediction, true)) throw new Error('Invalid ranked gene lists');
  return value as CellGemmaInput;
}
export function parseCellGemmaResult(raw: unknown, input: CellGemmaInput): CellGemmaResult {
  if (!plain(raw) || raw.model !== CELLGEMMA_MODEL || raw.dataset !== input.dataset || !validGenes(raw.residual_genes, true))
    throw new Error('Invalid CellGemma inference response');
  // Do not pass unvalidated text, scores, recommendations or clinical claims through.
  return { model: CELLGEMMA_MODEL, dataset: input.dataset, residual_genes: raw.residual_genes as string[],
    research_only: true, evidence_level: 'computational_hypothesis', warning: RESEARCH_WARNING };
}
