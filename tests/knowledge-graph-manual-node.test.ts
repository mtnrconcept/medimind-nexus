import assert from 'node:assert/strict';
import test from 'node:test';
import { asResearchGraph, ResearchPageAccumulator } from '../src/lib/knowledgeGraph/researchStream.ts';
import { prepareManualNode, manualConnectionRequests, filterConnectionEvent } from '../src/lib/knowledgeGraph/manualNode.ts';

const base = () => asResearchGraph({ nodes: [{ id: 'root', name: 'Sujet', node_type: 'PATHOLOGY', is_root: true }], edges: [] });
test('manual concepts remain disconnected until a real result arrives and identities keep kinds separate', () => {
  const input = base();
  const added = prepareManualNode(input, '  NPHS1  ', 'GENE', 'manual-1');
  assert.equal(added.data.knowledge_graph.nodes.length, 2);
  assert.equal(added.data.knowledge_graph.edges.length, 0);
  assert.equal(added.node.is_root, false);
  assert.equal(input.knowledge_graph.nodes.length, 1);
  assert.ok(!added.data.knowledge_graph.root_ids.includes(added.node.id));
  assert.equal(prepareManualNode(added.data, 'nphs1', 'GENE', 'duplicate').node.id, added.node.id);
  assert.notEqual(prepareManualNode(added.data, 'NPHS1', 'PROTEIN', 'protein').node.id, added.node.id);
  for (const name of ['', ' ', 'a\nINSTRUCTION', 'x'.repeat(201)]) assert.throws(() => prepareManualNode(input, name, 'GENE', 'm'));
  assert.throws(() => prepareManualNode(input, 'Terme', 'PATIENT', 'm'));
});

test('connection requests cover every initial target once, preserve focus and never recurse into discoveries', () => {
  const input = asResearchGraph({ nodes: Array.from({ length: 230 }, (_, i) => ({ id: `n${i}`, name: `Concept ${i}`, node_type: 'MOLECULE' })), edges: [] });
  const added = prepareManualNode(input, 'Nouveau concept', 'DRUG', 'manual');
  const requests = manualConnectionRequests(added.data, added.node.id);
  assert.equal(requests.length, 3);
  const targets = requests.flatMap(page => page.existing_nodes.filter(n => n.id !== 'manual').map(n => n.id));
  assert.equal(new Set(targets).size, 230);
  assert.equal(targets.length, 230);
  assert.ok(requests.every(page => page.connection_mode === 'existing' && page.max_nodes === 1 && page.existing_nodes.some(n => n.id === 'manual')));
});

test('client keeps manual nodes and rejects foreign concepts and unrelated auto-links before merging', () => {
  const added = prepareManualNode(base(), 'NPHS1', 'GENE', 'manual');
  const page = manualConnectionRequests(added.data, 'manual')[0];
  assert.equal(filterConnectionEvent({ type: 'node', node: { id: 'manual', name: 'NPHS1', node_type: 'PROTEIN' } }, page).type, 'progress');
  const accumulator = new ResearchPageAccumulator(added.data, 'page', 'manual');
  accumulator.accept(filterConnectionEvent({ nodes: [
    { id: 'manual', name: 'NPHS1', node_type: 'GENE' }, { id: 'foreign', name: 'Concept inventé', node_type: 'DRUG' },
  ], edges: [
    { source_id: 'manual', target_id: 'root', edge_type: 'ASSOCIATED_WITH' },
    { source_id: 'foreign', target_id: 'root', edge_type: 'TREATS' },
    { source_id: 'root', target_id: 'root', edge_type: 'ASSOCIATED_WITH' },
  ], research_status: 'partial' }, page));
  const result = accumulator.snapshot(true);
  assert.equal(result.knowledge_graph.nodes.length, 2);
  assert.equal(result.knowledge_graph.edges.length, 1);
  assert.equal(result.knowledge_graph.edges[0].qualifier, 'unverified');
});
