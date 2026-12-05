import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Vector3 } from 'three';
import { normalizeKnowledgeGraph } from '../src/lib/knowledgeGraph/model.ts';
import { buildSemanticLayout } from '../src/lib/knowledgeGraph/semanticLevels.ts';
import { easeOutCubic, perspectiveFitDistance } from '../src/lib/knowledgeGraph/camera.ts';

const graph = normalizeKnowledgeGraph({ nodes: [
  { id: 'root', name: 'Root', node_type: 'PATHOLOGY', is_root: true },
  ...Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, name: `Node ${i}`, node_type: 'DRUG' })),
], edges: [] });
const levels = new Map(graph.nodes.filter(n => n.id !== 'root').map(n => [n.id, 2 as const]));

test('3D semantic shells occupy all axes while preserving level distance and overrides', () => {
  const layout = buildSemanticLayout(graph, 'root', levels, {}, '3d');
  const points = layout.nodes.filter(n => !n.isCenter).map(n => n.position);
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(Math.min(...points.map(p => p[axis])) < -180);
    assert.ok(Math.max(...points.map(p => p[axis])) > 180);
  }
  for (const point of points) assert.ok(Math.abs(Math.hypot(...point) - 265) < 1e-8);
  assert.deepEqual(buildSemanticLayout(graph, 'root', levels, {}, '3d').positions, layout.positions);
  assert.deepEqual(buildSemanticLayout(graph, 'root', levels, { n0: [17, 42, -81] }, '3d').positions.get('n0'), [17, 42, -81]);
  assert.ok(buildSemanticLayout(graph, 'root', levels).nodes.every(n => n.position[2] === 0));
});

test('focus easing ends exactly at target and slows down towards the end', () => {
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.ok(easeOutCubic(0.25) > 0.25);
  assert.ok(easeOutCubic(0.5) - easeOutCubic(0.25) > easeOutCubic(0.75) - easeOutCubic(0.5));
});

test('perspective fitting includes depth and narrow screens; near nodes project larger', () => {
  const wide = perspectiveFitDistance(900, 900, 900, 45, 1.5);
  const narrow = perspectiveFitDistance(900, 900, 900, 45, 0.5);
  assert.ok(narrow > wide);
  assert.ok(perspectiveFitDistance(900, 900, 1800, 45, 1.5) > wide);
});

test('the perspective projection makes the same sphere larger in front than at the back', () => {
  const camera = new PerspectiveCamera(45, 1, 1, 30000);
  camera.position.set(0, 0, 1200);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const projectedRadius = (z: number) => Math.abs(new Vector3(9, 0, z).project(camera).x);
  assert.ok(projectedRadius(400) > projectedRadius(0));
  assert.ok(projectedRadius(0) > projectedRadius(-400));
});
