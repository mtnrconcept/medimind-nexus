import assert from 'node:assert/strict';
import test from 'node:test';
import { asResearchGraph, ResearchPageAccumulator } from '../src/lib/knowledgeGraph/researchStream.ts';
import { prepareManualNode, manualConnectionRequests, ManualBridgePage, filterConnectionEvent } from '../src/lib/knowledgeGraph/manualNode.ts';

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
  const requests = manualConnectionRequests(added.data, added.node.id).filter(page => page.connection_mode === 'existing');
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


test('a known direct link still schedules clinical bridges with the root included in every group', () => {
  const nodes = [{ id: 'root', name: 'Syndrome néphrotique', node_type: 'PATHOLOGY', is_root: true },
    { id: 'manual', name: 'Varicelle', node_type: 'PATHOLOGY' },
    ...Array.from({ length: 105 }, (_, i) => ({ id: 'n' + i, name: 'Concept ' + i, node_type: 'SIGN' })),
    { id: 'unrelated', name: 'Sujet isolé', node_type: 'SIGN' }];
  const linked = asResearchGraph({ nodes, edges: nodes.slice(1, -1).map(node => ({
    source: 'root', target: node.id, relationship: 'ASSOCIATED_WITH' })) });
  const pages = manualConnectionRequests(linked, 'manual');
  assert.deepEqual(pages.map(page => page.connection_mode), ['existing', 'existing', 'bridges', 'bridges']);
  assert.ok(pages.every(page => !page.existing_nodes.some(node => node.id === 'unrelated')));
  for (const page of pages.slice(2)) {
    assert.equal(page.existing_nodes[1].id, 'root');
    assert.equal(page.existing_nodes[1].is_root, true);
    assert.equal(page.max_depth, 4);
    assert.equal(page.max_nodes, 25);
  }
});

test('bridge stream buffers concepts and publishes only a complete path, preserving uncertain evidence', () => {
  const added = prepareManualNode(base(), 'Concept ajouté', 'ORGAN', 'manual');
  const request = manualConnectionRequests(added.data, 'manual')[1];
  const page = new ManualBridgePage(added.data, request, 'buffer');
  const accumulator = new ResearchPageAccumulator(added.data, 'outer', 'manual');
  for (const node of [{ id: 'c0', name: 'Concept ajouté', node_type: 'ORGAN', ring: 0 },
    { id: 'bridge', name: 'Intermédiaire', node_type: 'MECHANISM' }, { id: 'spur', name: 'Anatomie isolée', node_type: 'TISSUE' }]) {
    accumulator.accept(page.accept({ type: 'node', node }));
  }
  assert.equal(accumulator.snapshot().knowledge_graph.nodes.length, 2);
  accumulator.accept(page.accept({ type: 'edges', edges: [
    { source_id: 'bridge', target_id: 'c0', edge_type: 'ASSOCIATED_WITH', qualifier: 'research', evidence: { status: 'hypothesis', sources: [{ url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/', verification_status: 'verified' }] } },
    { source_id: 'root', target_id: 'bridge', edge_type: 'ASSOCIATED_WITH' },
    { source_id: 'c0', target_id: 'spur', edge_type: 'PART_OF' },
  ] }));
  accumulator.accept(page.accept({ type: 'complete', research_status: 'partial' }));
  const graph = accumulator.snapshot(true).knowledge_graph;
  assert.equal(graph.nodes.length, 3);
  assert.ok(!graph.nodes.some(node => node.name === 'Anatomie isolée'));
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.edges[0].qualifier, 'research');
  assert.equal(graph.root_ids.includes('manual'), false);
});

test('an interrupted or disconnected bridge page never publishes an isolated branch', () => {
  const added = prepareManualNode(base(), 'Concept ajouté', 'ORGAN', 'manual');
  const page = new ManualBridgePage(added.data, manualConnectionRequests(added.data, 'manual')[1], 'buffer');
  const result = page.accept({ nodes: [{ id: 'spur', name: 'Tissu', node_type: 'TISSUE' }],
    edges: [{ source_id: 'manual', target_id: 'spur', edge_type: 'PART_OF' }], research_status: 'partial' });
  assert.deepEqual(result.nodes, []);
  assert.deepEqual(result.edges, []);
  assert.match(JSON.stringify(result), /aucun chemin/i);
});


test('re-exploring an old isolated manual branch targets the original graph instead of its own anatomy', () => {
  const added = prepareManualNode(base(), 'Concept ajouté', 'ORGAN', 'manual');
  const old = asResearchGraph({ ...added.data, knowledge_graph: { ...added.data.knowledge_graph,
    nodes: [...added.data.knowledge_graph.nodes, { id: 'anatomy', name: 'Tissu isolé', node_type: 'TISSUE' }],
    edges: [{ source: 'manual', target: 'anatomy', relationship: 'PART_OF' }] } });
  const requests = manualConnectionRequests(old, 'manual');
  assert.deepEqual(requests[0].existing_nodes.map(node => node.id), ['manual', 'root']);
  assert.deepEqual(requests[1].existing_nodes, requests[0].existing_nodes);
});
