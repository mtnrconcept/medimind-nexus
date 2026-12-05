import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeKnowledgeGraph } from '../src/lib/knowledgeGraph/model.ts';
import { semanticLevels, buildSemanticLayout } from '../src/lib/knowledgeGraph/semanticLevels.ts';

test('semantic levels use real shortest paths and distinguish clinical roles from evidence', () => {
  const graph = normalizeKnowledgeGraph({ nodes: [
    { id: 'root', name: 'Maladie', node_type: 'PATHOLOGY', is_root: true },
    { id: 'symptom', name: 'Signe', node_type: 'SYMPTOM' },
    { id: 'drug', name: 'Médicament', node_type: 'DRUG' },
    { id: 'mechanism', name: 'Mécanisme', node_type: 'MECHANISM' },
    { id: 'interaction', name: 'Interaction', node_type: 'DRUG_INTERACTION' },
    { id: 'remote', name: 'Concept distant', node_type: 'DRUG' },
    { id: 'orphan', name: 'Concept isolé', node_type: 'DRUG' },
  ], edges: [
    { source_id: 'symptom', target_id: 'root', edge_type: 'MANIFESTATION_OF', qualifier: 'research' },
    { source_id: 'drug', target_id: 'root', edge_type: 'TREATS', qualifier: 'unverified' },
    { source_id: 'mechanism', target_id: 'root', edge_type: 'ASSOCIATED_WITH' },
    { source_id: 'drug', target_id: 'interaction', edge_type: 'INTERACTS_WITH' },
    { source_id: 'interaction', target_id: 'remote', edge_type: 'ASSOCIATED_WITH' },
  ] });
  const levels = semanticLevels(graph, 'root');
  assert.equal(levels.get('symptom'), 1);
  assert.equal(levels.get('drug'), 2);
  assert.equal(levels.get('mechanism'), 3);
  assert.equal(levels.get('interaction'), 3);
  assert.equal(levels.get('remote'), 4);
  assert.equal(levels.get('orphan'), null);
  const layout = buildSemanticLayout(graph, 'root', levels, { drug: [17, 42, 0] });
  assert.deepEqual(layout.positions.get('drug'), [17, 42, 0]);
  assert.equal(graph.edges.length, 5);
});
