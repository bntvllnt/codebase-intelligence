import type Graph from "graphology";
import betweennessCentrality from "graphology-metrics/centrality/betweenness.js";
import pagerank from "graphology-metrics/centrality/pagerank.js";

/**
 * Weighted PageRank for every node. Falls back to a uniform score when the algorithm cannot run.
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
 * Normalized betweenness centrality for every node. Scores every node 0 when the algorithm cannot run.
 * @param graph - Any directed graph.
 * @returns Score per node id.
 */
export function computeBetweenness(graph: Graph): Map<string, number> {
  const result = new Map<string, number>();
  try {
    const scores = betweennessCentrality(graph, { normalized: true });
    for (const [node, score] of Object.entries(scores)) {
      result.set(node, score);
    }
  } catch {
    graph.forEachNode((node: string) => result.set(node, 0));
  }
  return result;
}
