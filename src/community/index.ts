import Graph from "graphology";
import louvain from "graphology-communities-louvain";
import type { Cluster, CodebaseGraph } from "../types/index.js";

interface DependencyEdge {
  source: string;
  target: string;
  weight: number;
}

function addFileNodes(undirected: Graph, graph: CodebaseGraph): void {
  const fileNodes = graph.nodes
    .filter((node) => node.type === "file")
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const node of fileNodes) {
    if (!undirected.hasNode(node.id)) {
      undirected.addNode(node.id, { module: node.module });
    }
  }
}

function collectDependencyEdges(undirected: Graph, graph: CodebaseGraph): DependencyEdge[] {
  const dependencyEdges = new Map<string, DependencyEdge>();

  for (const edge of graph.edges) {
    if (!undirected.hasNode(edge.source) || !undirected.hasNode(edge.target)) continue;
    if (edge.source === edge.target) continue;

    const source = edge.source.localeCompare(edge.target) <= 0 ? edge.source : edge.target;
    const target = source === edge.source ? edge.target : edge.source;
    const key = `${source}\t${target}`;
    const existing = dependencyEdges.get(key);
    if (existing) {
      existing.weight += edge.weight;
    } else {
      dependencyEdges.set(key, { source, target, weight: edge.weight });
    }
  }

  return [...dependencyEdges.values()].sort((a, b) =>
    `${a.source}\t${a.target}`.localeCompare(`${b.source}\t${b.target}`)
  );
}

function buildUndirectedGraph(graph: CodebaseGraph): Graph {
  const undirected = new Graph({ type: "undirected" });
  addFileNodes(undirected, graph);
  for (const edge of collectDependencyEdges(undirected, graph)) {
    undirected.addEdge(edge.source, edge.target, { weight: edge.weight });
  }
  return undirected;
}

function groupByCommunity(communities: Record<string, number>): Map<number, string[]> {
  const clusterMap = new Map<number, string[]>();
  for (const [nodeId, clusterId] of Object.entries(communities).sort(([a], [b]) => a.localeCompare(b))) {
    const existing = clusterMap.get(clusterId) ?? [];
    existing.push(nodeId);
    clusterMap.set(clusterId, existing);
  }
  return clusterMap;
}

function countModules(files: string[], graph: CodebaseGraph): Map<string, number> {
  const moduleCounts = new Map<string, number>();
  for (const file of files) {
    const node = graph.nodes.find((n) => n.id === file);
    if (!node) continue;
    moduleCounts.set(node.module, (moduleCounts.get(node.module) ?? 0) + 1);
  }
  return moduleCounts;
}

function findDominantModule(files: string[], graph: CodebaseGraph): string {
  let dominant = "misc";
  let maxCount = 0;
  for (const [mod, count] of countModules(files, graph)) {
    if (count > maxCount) {
      maxCount = count;
      dominant = mod;
    }
  }
  return dominant;
}

function computeClusterCohesion(files: string[], graph: CodebaseGraph): number {
  if (files.length <= 1) return 1;

  const fileSet = new Set(files);
  let internalEdges = 0;
  let totalEdges = 0;

  for (const edge of graph.edges) {
    if (!fileSet.has(edge.source)) continue;
    totalEdges++;
    if (fileSet.has(edge.target)) {
      internalEdges++;
    }
  }

  return totalEdges === 0 ? 0 : internalEdges / totalEdges;
}

function toClusters(clusterMap: Map<number, string[]>, graph: CodebaseGraph): Array<Omit<Cluster, "id">> {
  const clusters: Array<Omit<Cluster, "id">> = [];
  for (const files of clusterMap.values()) {
    files.sort((a, b) => a.localeCompare(b));
    clusters.push({
      name: findDominantModule(files, graph),
      files,
      cohesion: computeClusterCohesion(files, graph),
    });
  }
  return clusters;
}

function compareClusters(a: Omit<Cluster, "id">, b: Omit<Cluster, "id">): number {
  return (
    b.files.length - a.files.length ||
    a.name.localeCompare(b.name) ||
    (a.files[0] ?? "").localeCompare(b.files[0] ?? "")
  );
}

/**
 * Detects communities with the Louvain algorithm on the undirected file dependency graph.
 * Output is deterministic: nodes and edges are inserted in sorted order and clusters are ranked by size, then name.
 * @param graph - Analyzed codebase graph; only file nodes and file edges are used.
 * @returns Clusters named after their dominant module, largest first, ids `cluster-0..n`.
 */
export function detectCommunities(graph: CodebaseGraph): Cluster[] {
  const undirected = buildUndirectedGraph(graph);
  if (undirected.order === 0) return [];

  const communities = louvain(undirected, { randomWalk: false });

  return toClusters(groupByCommunity(communities), graph)
    .sort(compareClusters)
    .map((cluster, index) => ({ id: `cluster-${index}`, ...cluster }));
}
