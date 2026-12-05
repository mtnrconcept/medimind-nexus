import { getGraphDistances, type KnowledgeGraphModel } from './model';
import type { ConstellationLayout, Point3, PositionedNode } from './layout';

export type SemanticLevel = 1 | 2 | 3 | 4 | 5;
export const SEMANTIC_LEVELS = [
  { level: 1, label: 'Cœur du sujet' }, { level: 2, label: 'Liens cliniques directs' },
  { level: 3, label: 'Mécanismes et contexte' }, { level: 4, label: 'Liens indirects' },
  { level: 5, label: 'Pistes éloignées' },
] as const;

/** A navigational heuristic based on existing paths and roles, never a medical assertion or evidence grade. */
export function semanticLevels(graph: KnowledgeGraphModel, centerId: string): Map<string, SemanticLevel | null> {
  const distance = getGraphDistances(graph, centerId);
  const defining = /^(MANIFESTATION_OF|MANIFESTS_AS|HAS_SYMPTOM|SYMPTOM_OF|DIAGNOSED_BY|BIOMARKER_OF|MEASURED_BY)$/;
  const result = new Map<string, SemanticLevel | null>();
  for (const node of graph.nodes) {
    if (node.id === centerId) continue;
    const d = distance.get(node.id);
    if (d === undefined) { result.set(node.id, null); continue; }
    if (d === 1) {
      const direct = graph.edges.filter(edge => (edge.source === centerId && edge.target === node.id) || (edge.target === centerId && edge.source === node.id));
      if (['manifestations', 'examinations'].includes(node.family) && direct.some(edge => defining.test(edge.relationship.toUpperCase()))) result.set(node.id, 1);
      else if (node.family === 'research') result.set(node.id, 5);
      else if (['mechanisms', 'molecules', 'genetics', 'anatomy'].includes(node.family)) result.set(node.id, 3);
      else result.set(node.id, 2);
    } else result.set(node.id, d === 2 ? 3 : d === 3 ? 4 : 5);
  }
  return result;
}

export function buildSemanticLayout(graph: KnowledgeGraphModel, centerId: string,
  levels: Map<string, SemanticLevel | null>, overrides: Record<string, Point3> = {}, mode: '2d' | '3d' = '2d'): ConstellationLayout {
  const radii = [150, 265, 385, 505, 625, 750];
  const positions = new Map<string, Point3>();
  const nodes: PositionedNode[] = [];
  const add = (node: KnowledgeGraphModel['nodes'][number], position: Point3, isCenter: boolean, showLabel: boolean) => {
    const actual = overrides[node.id] ?? position;
    const radius = isCenter ? 48 : 9;
    positions.set(node.id, actual);
    nodes.push({ node, position: actual, radius, isCenter, isCore: false, showLabel,
      labelOffset: isCenter ? [0, 0] : [radius + 6, 0], labelAnchor: isCenter ? 'middle' : 'start' });
  };
  const center = graph.nodes.find(node => node.id === centerId);
  if (center) add(center, [0, 0, 0], true, true);
  for (let i = 0; i < radii.length; i++) {
    const members = graph.nodes.filter(node => node.id !== centerId && (levels.get(node.id) ?? null) === (i === 5 ? null : i + 1))
      .sort((a, b) => a.family.localeCompare(b.family) || a.id.localeCompare(b.id));
    members.forEach((node, index) => {
      const angle = Math.PI / 2 - (index * 2 * Math.PI / Math.max(1, members.length));
      // Fibonacci shells spread each semantic level over the full sphere.
      // A nonzero phase also gives sparse levels a visible front/back offset.
      const z = 1 - 2 * (index + 0.5) / (members.length + 0.5);
      const longitude = index * Math.PI * (3 - Math.sqrt(5)) + i * 0.7;
      const equator = Math.sqrt(1 - z * z);
      const position: Point3 = mode === '3d'
        ? [Math.cos(longitude) * equator * radii[i], Math.sin(longitude) * equator * radii[i], z * radii[i]]
        : [Math.cos(angle) * radii[i], Math.sin(angle) * radii[i], 0];
      add(node, position, false, members.length <= 12 || index < 6);
    });
  }
  const extent = Math.max(850, ...nodes.map(item => Math.max(Math.abs(item.position[0]), Math.abs(item.position[1])) + 120));
  return { nodes, groups: [], positions, rings: radii.slice(0, 5).map((radius, index) => ({ level: index + 1, radius })),
    bounds: { width: extent * 2, height: extent * 2 } };
}
