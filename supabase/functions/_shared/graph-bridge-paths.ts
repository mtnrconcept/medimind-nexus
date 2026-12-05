/** Keep complete simple paths, ignoring arrow direction only for reachability.
 * A dangling branch or a cycle back through the focus never constitutes a bridge.
 * Work is bounded independently of provider output; returned evidence is untouched.
 */
export function selectBridgePaths(edges: ReadonlyArray<{ source: string; target: string }>, focus: string,
    targets: ReadonlySet<string>, maxDepth: number) {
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
            return;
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
