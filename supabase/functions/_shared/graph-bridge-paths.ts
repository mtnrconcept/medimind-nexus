export const clinicalBridgeGuidance = [
    'Explore aussi les chemins indirects lorsqu’un lien direct existe déjà.',
    'Examine les traitements et leurs indications, interactions, contre-indications, précautions, adaptations, surveillance, signes, symptômes et complications pertinents pour les racines is_root.',
    'Conserve les chemins distincts qui rejoignent le graphe, y compris via un traitement déjà présent.',
    'Précise la condition clinique de chaque lien.',
    'Distingue une contre-indication documentée (CONTRAINDICATED_IF), une précaution (CAUTION_IF), une adaptation (DOSE_ADJUSTMENT_IF) et une surveillance (MONITOR_WITH).',
    'Une précaution rénale ne justifie pas à elle seule une contre-indication.',
    'Ne présume ni traitement en cours ni insuffisance rénale chez un patient.',
].join(' ');

/** Keep complete simple paths, ignoring arrow direction only for reachability.
 * A dangling branch or a cycle back through the focus never constitutes a bridge.
 * Work is bounded independently of provider output; returned evidence is untouched.
 */
export function selectBridgePaths(edges: ReadonlyArray<{ source: string; target: string }>, focus: string,
    targets: ReadonlySet<string>, maxDepth: number, roots: ReadonlySet<string> = new Set()) {
    const adjacency = new Map<string, Array<{ next: string; index: number }>>();
    edges.forEach((edge, index) => {
        if (!edge.source || !edge.target || edge.source === edge.target) return;
        for (const [from, next] of [[edge.source, edge.target], [edge.target, edge.source]]) {
            const list = adjacency.get(from) ?? [];
            list.push({ next, index }); adjacency.set(from, list);
        }
    });
    const nodeIds = new Set<string>([focus]), edgeIndices = new Set<number>();
    const visited = new Set<string>([focus]), path: number[] = [];
    let work = 0, truncated = false;
    const walk = (id: string, depth: number) => {
        if (depth > 0 && targets.has(id)) {
            path.forEach(index => { edgeIndices.add(index); nodeIds.add(edges[index].source); nodeIds.add(edges[index].target); });
            if (roots.has(id)) return;
        }
        if (depth >= Math.min(4, Math.max(1, maxDepth))) return;
        for (const step of adjacency.get(id) ?? []) {
            if (++work > 50_000) { truncated = true; return; }
            if (visited.has(step.next)) continue;
            visited.add(step.next); path.push(step.index);
            walk(step.next, depth + 1);
            path.pop(); visited.delete(step.next);
            if (truncated) return;
        }
    };
    walk(focus, 0);
    return { nodeIds, edgeIndices, truncated };
}
