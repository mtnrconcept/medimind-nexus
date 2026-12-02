import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCellGemmaInput, parseCellGemmaResult, CELLGEMMA_MODEL } from '../supabase/functions/cellgemma-research/contract.ts';
const input = { dataset: 'tahoe', perturbation: { type: 'small_molecule', target: 'rapamycin', smiles: 'CCO', concentration: '1 uM' },
  source_genes: ['ACTB','GAPDH'], mean_global_prediction: ['+STAT1','-MYC'] };
test('validates a complete experimental request without patient context', () => {
  assert.deepEqual(parseCellGemmaInput(input), input);
});
test('rejects missing mean baseline, unsupported decoder and patient attributes', () => {
  assert.throws(() => parseCellGemmaInput({ ...input, mean_global_prediction: [] }));
  assert.throws(() => parseCellGemmaInput({ ...input, dataset: 'unknown' }));
  assert.throws(() => parseCellGemmaInput({ ...input, patient_id: '123' }));
  assert.throws(() => parseCellGemmaInput({ ...input, perturbation: { ...input.perturbation, clinical_note: 'private' } }));
  assert.throws(() => parseCellGemmaInput({ ...input, source_genes: ['ACTB', 'ACTB'] }));
});
test('drops unexpected model claims and retains only biological residuals', () => {
  const validated = parseCellGemmaInput(input);
  const result = parseCellGemmaResult({ model: CELLGEMMA_MODEL, dataset: 'tahoe', residual_genes: ['+STAT1','-MYC'],
    recommended_dose: '100mg', is_cure: true, research_only: false }, validated);
  assert.deepEqual(result.residual_genes, ['+STAT1','-MYC']);
  assert.equal(result.research_only, true);
  assert.equal(result.evidence_level, 'computational_hypothesis');
  assert.equal('recommended_dose' in result, false);
  assert.throws(() => parseCellGemmaResult({ model: CELLGEMMA_MODEL, dataset: 'tahoe', residual_genes: ['STAT1'] }, validated));
  assert.throws(() => parseCellGemmaResult({ model: 'gpt-5', dataset: 'tahoe', residual_genes: ['+STAT1'] }, validated));
});
