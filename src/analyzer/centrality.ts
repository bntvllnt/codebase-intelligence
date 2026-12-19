import type Graph from "graphology";
import betweennessCentrality from "graphology-metrics/centrality/betweenness.js";
import pagerank from "graphology-metrics/centrality/pagerank.js";

/**
 * Weighted PageRank for every node. Falls back to a uniform score when the algorithm cannot run
 * (an empty graph, or an edge weight of zero or infinity).
 * @param graph - File dependency graph with a numeric `weight` edge attribute.
 * @returns Score per node id.
 */
export function computePageRank(graph: Graph): Map<string, number> {
  const result = new Map<string, number>();
  try {
    const scores = pagerank(graph, { alpha: 0.85, getEdgeWeight: "weight" });
    for (const [node, score] of Object.entries(scores)) {
      result.set(node, score);
    }
  } catch {
    graph.forEachNode((node: string) => result.set(node, 1 / graph.order));
  }
  return result;
}

/**
 * Normalized betweenness centrality for every node.
 * @param graph - Any directed graph.
 * @returns Score per node id; empty for an empty graph, which the algorithm cannot score.
 */
export function computeBetweenness(graph: Graph): Map<string, number> {
  const result = new Map<string, number>();
  if (graph.order === 0) return result;
  for (const [node, score] of Object.entries(betweennessCentrality(graph, { normalized: true }))) {
    result.set(node, score);
  }
  return result;
}

/**
 * Looks up a node's score, treating a node the algorithm did not score as 0.
 * @param scores - Scores from `computePageRank` or `computeBetweenness`.
 * @param id - Node id.
 * @returns The score, or 0 when the node has none.
 */
export function scoreOf(scores: ReadonlyMap<string, number>, id: string): number {
  return scores.get(id) ?? 0;
}
