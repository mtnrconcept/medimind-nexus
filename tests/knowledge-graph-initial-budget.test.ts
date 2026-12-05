import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_INITIAL_NODES, initialNodeLimit, initialPageCount, initialPriorityTerms, initialResearchRequest, limitInitialGraph } from '../src/lib/knowledgeGraph/initialResearch.ts';
import { asResearchGraph } from '../src/lib/knowledgeGraph/researchStream.ts';

const base = asResearchGraph({ nodes: [{ id: 'root', name: 'syndrome néphrotique', node_type: 'PATHOLOGY', is_root: true }], edges: [] });
test('initial budget is bounded and every preset has a finite research plan', () => {
  for (const value of [undefined, NaN, Infinity, -10, 35, 501, '500']) assert.equal(initialNodeLimit(value), DEFAULT_INITIAL_NODES);
  for (const maximum of [50, 100, 150, 250, 500]) {
    assert.equal(initialNodeLimit(maximum), maximum);
    assert.equal(initialPageCount(maximum), maximum / 50);
    assert.equal(initialResearchRequest(['Sujet'], maximum, initialPageCount(maximum), base), null);
  }
});
test('first pages explicitly search relevant treatment names without fabricating nodes', () => {
  assert.deepEqual(initialPriorityTerms(['Syndrome néphrotique pédiatrique']), ['ciclosporine', 'prednisolone']);
  assert.deepEqual(initialPriorityTerms(['asthme']), []);
  const first = initialResearchRequest(['syndrome néphrotique'], 150, 0, base)!;
  assert.equal(first.research_focus, 'clinical_core');
  assert.deepEqual(first.priority_terms, ['ciclosporine', 'prednisolone']);
  assert.equal(initialResearchRequest(['syndrome néphrotique'], 150, 1, base)!.research_focus, 'treatments');
  assert.equal(base.knowledge_graph.nodes.length, 1);
});
test('continuation references the accumulated graph and uses the remaining total budget', () => {
  const graph = asResearchGraph({ nodes: [...base.knowledge_graph.nodes, ...Array.from({ length: 47 }, (_, i) => ({ id: 'n' + i, name: 'Concept ' + i, node_type: 'DRUG' }))], edges: [] });
  const request = initialResearchRequest(['syndrome néphrotique'], 50, 0, graph)!;
  assert.equal(request.max_nodes, 3);
  assert.equal((request.existing_nodes as unknown[]).length, 48);
  assert.equal(initialResearchRequest([], 50, 0, base), null);
});
test('global limit keeps roots and previously received nodes, removes dangling edges and preserves evidence', () => {
  const graph = asResearchGraph({ nodes: [...Array.from({ length: 52 }, (_, i) => ({ id: 'n' + i, name: 'Concept ' + i, node_type: 'DRUG' })), ...base.knowledge_graph.nodes],
    edges: [{ source: 'n0', target: 'root', relationship: 'TREATS', context: 'Population étudiée', evidence: { status: 'limited', sources: [{ url: 'https://example.org/study' }] } },
      { source: 'n51', target: 'root', relationship: 'ASSOCIATED_WITH' }] });
  const limited = limitInitialGraph(graph, 50);
  assert.equal(limited.knowledge_graph.nodes.length, 50);
  assert.ok(limited.knowledge_graph.nodes.some(node => node.id === 'root'));
  assert.equal(limited.knowledge_graph.edges.length, 1);
  assert.equal(limited.knowledge_graph.edges[0].evidence.sources[0].url, 'https://example.org/study');
  assert.equal(limited.research.status, 'partial');
  assert.equal(limited.research.exploration?.initial_budget_reached, true);
  assert.equal(initialResearchRequest(['Sujet'], 50, 0, limited), null);
});
