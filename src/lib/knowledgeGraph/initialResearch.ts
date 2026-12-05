import { normalizeGraphSearch, normalizeKnowledgeGraph } from './model';
import type { ResearchGraphData } from './researchStream';

export const INITIAL_NODE_OPTIONS = [50, 100, 150, 250, 500] as const;
export const DEFAULT_INITIAL_NODES = 150;
export const INITIAL_PAGE_SIZE = 50;
const FOCUSES = ['clinical_core', 'treatments', 'mechanisms', 'complications', 'examinations',
  'interactions', 'genetics', 'causes', 'research', 'daily_life'] as const;

export function initialNodeLimit(value: unknown): number {
  return typeof value === 'number' && INITIAL_NODE_OPTIONS.some(option => option === value) ? value : DEFAULT_INITIAL_NODES;
}

/** Search priorities are questions, never pre-inserted nodes or clinical assertions. */
export function initialPriorityTerms(pathologies: string[]): string[] {
  return pathologies.some(name => /\b(syndrome nephrotique|nephrotic syndrome)\b/.test(normalizeGraphSearch(name)))
    ? ['ciclosporine', 'prednisolone'] : [];
}

export function initialPageCount(limit: number): number {
  return Math.ceil(initialNodeLimit(limit) / INITIAL_PAGE_SIZE);
}

export function initialResearchRequest(pathologies: string[], limit: number, page: number, base: ResearchGraphData): Record<string, unknown> | null {
  const maximum = initialNodeLimit(limit);
  if (page < 0 || page >= initialPageCount(maximum) || !pathologies.length) return null;
  const graph = normalizeKnowledgeGraph(base);
  const remaining = maximum - graph.nodes.length;
  if (remaining <= 0) return null;
  return { topic: pathologies[0], pathologies, max_nodes: Math.min(INITIAL_PAGE_SIZE, remaining + pathologies.length), max_depth: 4,
    include_pubmed: true, include_fda: true, streaming: true,
    research_focus: FOCUSES[page], priority_terms: page < 2 ? initialPriorityTerms(pathologies) : [],
    existing_nodes: graph.nodes.map(node => ({ id: node.id, name: node.name, node_type: node.node_type,
      canonical_id: node.canonical_id, family: node.family, is_root: graph.root_ids.includes(node.id) })),
  };
}

/** Keep previous concepts first, preserve centres and remove dangling edges at the global budget. */
export function limitInitialGraph(data: ResearchGraphData, limit: number): ResearchGraphData {
  const maximum = initialNodeLimit(limit);
  const graph = data.knowledge_graph;
  const selected = [...graph.nodes.filter(node => graph.root_ids.includes(node.id)),
    ...graph.nodes.filter(node => !graph.root_ids.includes(node.id))].slice(0, maximum);
  const ids = new Set(selected.map(node => node.id));
  const capped = graph.nodes.length > maximum;
  const reached = graph.nodes.length >= maximum;
  return { ...data, knowledge_graph: capped ? normalizeKnowledgeGraph({ ...graph, nodes: selected,
    edges: graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) }) : graph,
    research: { ...data.research,
      ...(capped ? { status: 'partial' as const } : {}),
      exploration: { ...data.research.exploration, initial_max_nodes: maximum, initial_budget_reached: reached,
        ...(capped ? { truncated: true } : {}) },
      limitations: reached ? [...new Set([...data.research.limitations, `Plafond initial de ${maximum} nœuds atteint. D’autres concepts peuvent rester à explorer.`])] : data.research.limitations,
    } };
}
