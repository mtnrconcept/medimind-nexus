import { useCallback, useEffect, useRef, useState } from 'react';
import { useAI } from '@/contexts/AIContext';
import { aiFetch, supabase } from '@/integrations/supabase/client';
import type { RadialRingsData, RingNode } from '@/types/graph';
import { normalizeKnowledgeGraph } from '@/lib/knowledgeGraph/model';
import { asResearchGraph, createLocalResearchEvent, readResearchResponse, ResearchPageAccumulator, type ResearchGraphData } from '@/lib/knowledgeGraph/researchStream';
import { prepareManualNode, manualConnectionRequests, manualBridgeRequests, needsManualBridge, ManualBridgePage, filterConnectionEvent, type ManualNodeInput, type ManualConnectionRequest } from '@/lib/knowledgeGraph/manualNode';

interface Run {
  body: Record<string, unknown>;
  base: ResearchGraphData;
  scope: string;
  focusId?: string;
  pages?: ManualConnectionRequest[];
  pageOffset?: number;
  bridgePages?: ManualConnectionRequest[];
}

function seedGraph(pathologies: string[]): ResearchGraphData {
  return asResearchGraph({ knowledge_graph: { nodes: pathologies.map((name, index) => ({ id: `query-${index}`, name,
    node_type: 'PATHOLOGY', family: 'pathologies', ring: 0, is_root: true, parent_pathology: name,
    properties: { description: 'Point de départ de la recherche.' } })), edges: [] }, micro_signals: [], hypotheses: [] });
}

export function useKnowledgeGraphSession({ isOpen, pathologies, initialData }: {
  isOpen: boolean; pathologies: string[]; initialData?: RadialRingsData;
}) {
  const { llmMode, invokeAI } = useAI();
  const ai = useRef({ llmMode, invokeAI });
  ai.current = { llmMode, invokeAI };
  const [data, setData] = useState<ResearchGraphData>(() => asResearchGraph(initialData ?? {}));
  const dataRef = useRef(data);
  const [isLoading, setIsLoading] = useState(false);
  const [progressMessage, setProgressMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const lastRun = useRef<Run | null>(null);
  const initialized = useRef('');
  const previousInitial = useRef<unknown>(undefined);
  const key = JSON.stringify([...new Set(pathologies.map(value => value.trim()).filter(Boolean))].slice(0, 12));

  const publish = useCallback((next: ResearchGraphData) => { dataRef.current = next; if (mounted.current) setData(next); }, []);

  const run = useCallback(async (request: Run) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const runId = ++generation.current;
    lastRun.current = request;
    setIsLoading(true); setError(null); setProgressMessage('Recherche des sources et des concepts…');
    const scopeHash = [...request.scope].reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619), 2166136261) >>> 0;
    let accumulator = new ResearchPageAccumulator(request.base, `page-${scopeHash.toString(36)}-${runId}`, request.focusId);
    const pages = [...(request.pages ?? [request.body])];
    let bridgePages = request.bridgePages;
    let bridgePage: ManualBridgePage | undefined;
    let base = request.base;
    let pageIndex = 0;
    let partialPage = false;
    let flush: ReturnType<typeof setTimeout> | undefined;
    const isCurrent = () => generation.current === runId && !controller.signal.aborted && mounted.current;
    const onEvent = (event: Record<string, unknown>) => {
      if (!isCurrent()) return;
      const safeEvent = bridgePage ? bridgePage.accept(event) : request.pages ? filterConnectionEvent(event, pages[pageIndex] as ManualConnectionRequest) : event;
      accumulator.accept(safeEvent);
      if (event.type === 'progress' && typeof event.message === 'string') setProgressMessage(`${request.pages ? `Recherche des liens · groupe ${(request.pageOffset ?? 0) + pageIndex + 1} : ` : ''}${event.message}`);
      if (event.type === 'node') setProgressMessage('Ajout des concepts et conservation de leurs références…');
      if (event.type === 'complete') { if (flush) clearTimeout(flush); flush = undefined; publish(accumulator.snapshot(true)); }
      else if (!flush) flush = setTimeout(() => { flush = undefined; if (isCurrent()) publish(accumulator.snapshot()); }, 100);
    };
    try {
      for (pageIndex = 0; pageIndex < pages.length; pageIndex++) {
        if (!isCurrent()) break;
        const body = pages[pageIndex];
        lastRun.current = { ...request, base, ...(request.pages ? { bridgePages, pages: pages.slice(pageIndex) as ManualConnectionRequest[], pageOffset: (request.pageOffset ?? 0) + pageIndex } : {}) };
        accumulator = new ResearchPageAccumulator(base, `page-${scopeHash.toString(36)}-${runId}-${pageIndex}`, request.focusId);
        bridgePage = body.connection_mode === 'bridges' ? new ManualBridgePage(base, body as ManualConnectionRequest, `bridge-${runId}-${pageIndex}`) : undefined;
        setProgressMessage(bridgePage ? 'Recherche d’intermédiaires reliant le concept au graphe existant…' : 'Recherche de liens directs avec les concepts existants…');
        if (ai.current.llmMode === 'local') {
          const result = await ai.current.invokeAI('deep-research-graph', { ...body, streaming: false, max_nodes: Math.min(Number(body.max_nodes) || 35, 35) });
          if (result.error) throw result.error;
          onEvent(createLocalResearchEvent(result.data));
        } else {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session) throw new Error('Connectez-vous pour lancer une recherche.');
          const response = await aiFetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/deep-research-graph`, {
            method: 'POST', signal: controller.signal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`,
              apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY,
              'x-ai-scope': 'knowledge-graph-v2' },
            body: JSON.stringify(body),
          });
          await readResearchResponse(response, onEvent, controller.signal);
        }
        if (!isCurrent()) break;
        base = accumulator.snapshot(true);
        partialPage ||= base.research.status === 'partial';
        if (base.research.status === 'unavailable') throw new Error('La recherche des relations est indisponible. Les concepts et les résultats précédents restent conservés.');
        if (pageIndex === pages.length - 1 && bridgePages && request.focusId) {
          if (needsManualBridge(base, request.focusId, bridgePages)) pages.push(...bridgePages);
          bridgePages = undefined;
        }
      }
      if (isCurrent()) {
        const final = accumulator.snapshot(true);
        if (request.pages && partialPage) final.research.status = 'partial';
        publish(final);
        lastRun.current = null;
        setProgressMessage(request.pages ? 'Recherche des liens terminée. Une absence de lien retourné ne prouve pas une absence de relation.' : final.research.status === 'complete' ? 'Recherche terminée.' : 'Résultat partiel conservé.');
        if (final.research.status === 'unavailable') setError('La synthèse est indisponible. L’état des sources et les concepts reçus sont conservés.');
      }
    } catch (cause) {
      if (isCurrent()) {
        publish(accumulator.snapshot(true));
        setError(cause instanceof Error ? cause.message : 'La recherche a été interrompue. Les éléments reçus restent disponibles.');
      }
    } finally {
      if (flush) clearTimeout(flush);
      if (generation.current === runId) { active.current = null; if (mounted.current) setIsLoading(false); }
    }
  }, [publish]);

  const loadGraph = useCallback((input: unknown) => {
    // Detach this observer; an accepted durable server job continues in the activity panel.
    active.current?.abort(); active.current = null; generation.current += 1; lastRun.current = null;
    publish(asResearchGraph(input)); setError(null); setIsLoading(false); setProgressMessage('');
  }, [publish]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; if (active.current) initialized.current = ''; active.current?.abort(); active.current = null; generation.current += 1; };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (initialData && previousInitial.current !== initialData) {
      previousInitial.current = initialData; initialized.current = key; loadGraph(initialData); return;
    }
    if (initialized.current === key) return;
    const paths = JSON.parse(key) as string[];
    if (!paths.length) return;
    initialized.current = key;
    const base = seedGraph(paths);
    loadGraph(base);
    void run({ body: { topic: paths[0], pathologies: paths, max_nodes: 60, max_depth: 3,
      include_pubmed: true, include_fda: true, streaming: true }, base, scope: 'initial' });
  }, [isOpen, key, initialData, loadGraph, publish, run]);

  const expandNode = useCallback((node: RingNode) => {
    const base = dataRef.current;
    const normalized = normalizeKnowledgeGraph(base);
    if (normalized.nodes.find(item => item.id === node.id)?.properties.manual_concept === true) {
      const pages = manualConnectionRequests(base, node.id);
      if (pages.length) void run({ base, body: pages[0], pages, bridgePages: manualBridgeRequests(pages), focusId: node.id, scope: `manual-expand-${node.id}` });
      return;
    }
    const ordered = [...normalized.nodes].sort((a, b) => Number(b.id === node.id) - Number(a.id === node.id));
    void run({ base, focusId: node.id, scope: `expand-${node.id}-${normalized.nodes.length}`,
      body: { topic: node.name, topic_type: node.node_type, max_nodes: 40, max_depth: 3,
        ...(node.node_type === 'DRUG' || node.node_type === 'MEDICATION' ? { medication: node.name } : {}),
        include_pubmed: true, include_fda: true, streaming: true,
        existing_nodes: ordered.slice(0, 150).map(item => ({ id: item.id, name: item.name, node_type: item.node_type,
          canonical_id: item.canonical_id, family: item.family })) } });
  }, [run]);

  const deepAnalysis = useCallback(() => {
    const base = dataRef.current;
    const graph = normalizeKnowledgeGraph(base);
    const root = graph.nodes.find(node => graph.root_ids.includes(node.id)) ?? graph.nodes[0];
    if (!root) return;
    void run({ base, focusId: root.id, scope: `deeper-${graph.nodes.length}-${graph.edges.length}`,
      body: { topic: root.name, topic_type: root.node_type, max_nodes: 80, max_depth: 4,
        include_pubmed: true, include_fda: true, streaming: true,
        existing_nodes: graph.nodes.slice(0, 150).map(item => ({ id: item.id, name: item.name, node_type: item.node_type,
          canonical_id: item.canonical_id, family: item.family })) } });
  }, [run]);

  const addManualNode = useCallback((input: ManualNodeInput) => {
    if (active.current) throw new Error('Attendez la fin de la recherche en cours avant d’ajouter un concept.');
    const prepared = prepareManualNode(dataRef.current, input.name, input.nodeType, `manual-${crypto.randomUUID()}`);
    const pages = manualConnectionRequests(prepared.data, prepared.node.id);
    publish(prepared.data);
    if (pages.length) void run({ body: pages[0], pages, bridgePages: manualBridgeRequests(pages), base: prepared.data, focusId: prepared.node.id, scope: `manual-${prepared.node.id}` });
    else { setError(null); setProgressMessage('Concept ajouté. Aucun autre concept à relier dans ce graphe.'); }
    return prepared.node.id;
  }, [publish, run]);

  return { data, isLoading, progressMessage, error, expandNode, deepAnalysis, loadGraph, addManualNode,
    retry: () => { if (lastRun.current) void run({ ...lastRun.current, base: dataRef.current }); } };
}
