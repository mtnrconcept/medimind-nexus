import { getGraphDistances, normalizeGraphSearch, normalizeKnowledgeNode, type KnowledgeNode } from './model';
import { selectBridgePaths } from '../../../supabase/functions/_shared/graph-bridge-paths.ts';
import { asResearchGraph, ResearchPageAccumulator, type ResearchGraphData } from './researchStream';

export const MANUAL_NODE_TYPES = [
  ['PATHOLOGY', 'Pathologie'], ['DRUG', 'Médicament'], ['TREATMENT', 'Traitement'],
  ['SYMPTOM', 'Symptôme'], ['SIGN', 'Signe clinique'], ['GENE', 'Gène'], ['GENETIC_VARIANT', 'Variant génétique'],
  ['PROTEIN', 'Protéine'], ['ANTIBODY', 'Anticorps'], ['MOLECULE', 'Molécule'], ['CYTOKINE', 'Cytokine'],
  ['MECHANISM', 'Mécanisme'], ['PATHWAY', 'Voie biologique'], ['CELL', 'Cellule'], ['ORGAN', 'Organe'],
  ['BIOMARKER', 'Biomarqueur'], ['TEST', 'Examen'], ['COMPLICATION', 'Complication'],
  ['EXPOSURE', 'Exposition'], ['NUTRITION', 'Alimentation'], ['HYPOTHESIS', 'Hypothèse'],
] as const;
export const MAX_MANUAL_TARGETS = 1000;
export const MANUAL_BATCH_SIZE = 100;
export interface ManualNodeInput { name: string; nodeType: string }
export interface ManualConnectionRequest extends Record<string, unknown> {
  topic: string; topic_type: string; connection_mode: 'existing' | 'bridges'; max_nodes: number; max_depth: number;
  existing_nodes: Array<{ id: string; name: string; node_type: string; canonical_id?: string; family: string; is_root?: boolean }>;
}

export function prepareManualNode(data: ResearchGraphData, name: string, nodeType: string, id: string): { data: ResearchGraphData; node: KnowledgeNode } {
  const label = name.trim();
  if (!label || label.length > 200 || /\p{Cc}/u.test(name) || !MANUAL_NODE_TYPES.some(([type]) => type === nodeType)) throw new Error('Indiquez un concept de 1 à 200 caractères et un type valide.');
  const candidate = normalizeKnowledgeNode({ id, name: label, node_type: nodeType, is_root: false,
    source: 'Ajout manuel', properties: { manual_concept: true, description: 'Concept ajouté pour orienter la recherche. Aucun lien médical implicite.' } });
  if (!candidate) throw new Error('Ce concept ne peut pas être ajouté.');
  const term = normalizeGraphSearch(label);
  const matches = data.knowledge_graph.nodes.filter(node => node.entity_kind === candidate.entity_kind &&
    [node.name, ...node.aliases].some(alias => normalizeGraphSearch(alias) === term));
  if (matches.length > 1) throw new Error('Plusieurs concepts correspondent à ce nom. Sélectionnez le nœud souhaité dans le graphe.');
  if (matches.length === 1) return { data, node: matches[0] };
  if (data.knowledge_graph.nodes.some(node => node.id === id)) throw new Error('Identifiant de concept déjà utilisé.');
  return { node: candidate, data: asResearchGraph({ ...data, knowledge_graph: {
    ...data.knowledge_graph, nodes: [...data.knowledge_graph.nodes, candidate],
  } }) };
}

/** Freeze the target list before research. Two bounded phases in groups of 100 concepts; no recursive generation. */
export function manualConnectionRequests(data: ResearchGraphData, focusId: string): ManualConnectionRequest[] {
  const focus = data.knowledge_graph.nodes.find(node => node.id === focusId);
  if (!focus) throw new Error('Le concept à relier est absent du graphe.');
  const graph = data.knowledge_graph;
  // An old isolated expansion must not satisfy itself by linking to its own anatomy.
  const rootGraph = graph.root_ids.includes(focusId) ? graph : { ...graph,
    edges: graph.edges.filter(edge => edge.source !== focusId && edge.target !== focusId) };
  const rooted = new Set(graph.root_ids.flatMap(id => [...getGraphDistances(rootGraph, id).keys()]));
  const targets = graph.nodes.filter(node => node.id !== focusId && (!rooted.size || rooted.has(node.id)))
    .sort((a, b) => Number(b.is_root) - Number(a.is_root));
  if (targets.length > MAX_MANUAL_TARGETS) throw new Error(`La recherche automatique accepte ${MAX_MANUAL_TARGETS} concepts au maximum. Utilisez un graphe plus restreint.`);
  if ([focus, ...targets].some(node => [node.id, node.name, node.node_type, node.canonical_id ?? 'local'].some(value => value.length > 200 || /\p{Cc}/u.test(value)))) throw new Error('Un concept comporte un nom ou un identifiant trop long pour être recherché. Corrigez le graphe avant de continuer.');
  const context = (node: KnowledgeNode) => ({ id: node.id, name: node.name, node_type: node.node_type, canonical_id: node.canonical_id, family: node.family, ...(graph.root_ids.includes(node.id) ? { is_root: true } : {}) });
  const direct: ManualConnectionRequest[] = Array.from({ length: Math.ceil(targets.length / MANUAL_BATCH_SIZE) }, (_, index) => ({
    topic: focus.name, topic_type: focus.node_type, connection_mode: 'existing', max_nodes: 1,
    max_depth: 1, include_pubmed: true, include_fda: true, include_web: true, streaming: true,
    ...(focus.entity_kind === 'drug' ? { medication: focus.name } : {}),
    existing_nodes: [focus, ...targets.slice(index * MANUAL_BATCH_SIZE, (index + 1) * MANUAL_BATCH_SIZE)].map(context),
  }));
  const roots = targets.filter(node => graph.root_ids.includes(node.id)).slice(0, 12).map(context);
  const pinned = new Set(roots.map(node => node.id));
  const bridges: ManualConnectionRequest[] = direct.map(page => ({
    ...page, connection_mode: 'bridges', max_nodes: 25, max_depth: 4,
    existing_nodes: [context(focus), ...roots, ...page.existing_nodes.slice(1).filter(node => !pinned.has(node.id))],
  }));
  return [...direct, ...bridges];
}

/** Defence for older/local providers: only accept edges between the explicit focus and this target snapshot. */
export function filterConnectionEvent(event: Record<string, unknown>, request: ManualConnectionRequest): Record<string, unknown> {
  const focusId = request.existing_nodes[0].id;
  const focus = normalizeKnowledgeNode(request.existing_nodes[0])!;
  const allowed = new Set(request.existing_nodes.map(node => node.id));
  const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const endpoint = (value: unknown) => typeof value === 'string' ? value : object(value).id;
  const centerAllowed = (value: unknown) => {
    const node = normalizeKnowledgeNode(value);
    return node?.id === focusId && node.entity_kind === focus.entity_kind && normalizeGraphSearch(node.name) === normalizeGraphSearch(focus.name)
      && (!focus.canonical_id || !node.canonical_id || focus.canonical_id === node.canonical_id);
  };
  const edgeAllowed = (value: unknown) => {
    const edge = object(value);
    const from = endpoint(edge.source_id ?? edge.source ?? edge.source_node_id), to = endpoint(edge.target_id ?? edge.target ?? edge.target_node_id);
    return typeof from === 'string' && typeof to === 'string' && from !== to && allowed.has(from) && allowed.has(to) && (from === focusId || to === focusId);
  };
  if (event.type === 'node' && !centerAllowed(event.node)) return { type: 'progress' };
  return { ...event,
    ...(Array.isArray(event.nodes) ? { nodes: event.nodes.filter(centerAllowed) } : {}),
    ...(Array.isArray(event.edges) ? { edges: event.edges.filter(edgeAllowed) } : {}),
  };
}


/** Buffer a bridge page until both ends arrive. Never stream an isolated branch into the graph. */
export class ManualBridgePage {
  private accumulator: ResearchPageAccumulator;
  private existingIds: Set<string>;
  constructor(base: ResearchGraphData, private request: ManualConnectionRequest, scope: string) {
    // Validate this page's proposed paths independently of unrelated edges in the saved graph.
    const anchors = { ...base, knowledge_graph: { ...base.knowledge_graph, edges: [] } };
    this.accumulator = new ResearchPageAccumulator(anchors, scope, request.existing_nodes[0].id);
    this.existingIds = new Set(base.knowledge_graph.nodes.map(node => node.id));
  }
  accept(event: Record<string, unknown>): Record<string, unknown> {
    this.accumulator.accept(event);
    if (event.type !== 'complete' && !(!event.type && Array.isArray(event.nodes))) {
      return event.type === 'sources' || event.type === 'progress' || event.type === 'error' ? event : { type: 'progress' };
    }
    const data = this.accumulator.snapshot(true), graph = data.knowledge_graph;
    const paths = selectBridgePaths(graph.edges, this.request.existing_nodes[0].id,
      new Set(this.request.existing_nodes.slice(1).map(node => node.id)), this.request.max_depth,
      new Set(this.request.existing_nodes.filter(node => node.is_root).map(node => node.id)));
    const edges = graph.edges.filter((edge, index) => paths.edgeIndices.has(index));
    const limitations = [...data.research.limitations];
    if (!edges.length) limitations.push('Aucun chemin vers le graphe existant trouvé dans cette recherche. Cela ne prouve pas une absence de relation.');
    if (paths.truncated) limitations.push('Recherche de chemins partielle : limite de calcul atteinte.');
    return { nodes: graph.nodes.filter(node => paths.nodeIds.has(node.id) && !this.existingIds.has(node.id)), edges,
      research: { ...data.research, status: paths.truncated ? 'partial' : data.research.status, limitations } };
  }
}
