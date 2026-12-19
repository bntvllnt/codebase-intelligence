import type Graph from "graphology";
import pagerank from "graphology-metrics/centrality/pagerank.js";
import type { BuiltGraph } from "../graph/index.js";
import type { SymbolMetrics } from "../types/index.js";
import { computeBetweenness } from "./centrality.js";

function computeSymbolPageRank(callGraph: Graph): Map<string, number> {
  const result = new Map<string, number>();
  if (callGraph.order === 0) return result;
  try {
    const scores = pagerank(callGraph, { alpha: 0.85, getEdgeWeight: null });
    for (const [node, score] of Object.entries(scores)) {
      result.set(node, score);
    }
  } catch {
    callGraph.forEachNode((node: string) => { result.set(node, 0); });
  }
  return result;
}

function symbolEntry(
  callGraph: Graph,
  id: string,
  name: string,
  file: string,
  pageRank: ReadonlyMap<string, number>,
  betweenness: ReadonlyMap<string, number>,
): SymbolMetrics {
  return {
    symbolId: id,
    name,
    file,
    fanIn: callGraph.hasNode(id) ? callGraph.inDegree(id) : 0,
    fanOut: callGraph.hasNode(id) ? callGraph.outDegree(id) : 0,
    pageRank: pageRank.get(id) ?? 0,
    betweenness: betweenness.get(id) ?? 0,
  };
}

/**
 * Per-symbol fan-in, fan-out, PageRank and betweenness from the call graph.
 * Declared symbols come first, then call-graph nodes that had no declaration.
 * @param built - Built file and call graphs.
 * @returns Metrics per symbol id.
 */
export function computeSymbolMetrics(built: BuiltGraph): Map<string, SymbolMetrics> {
  const { callGraph, symbolNodes } = built;
  const pageRank = computeSymbolPageRank(callGraph);
  const betweenness = computeBetweenness(callGraph);

  const metrics = new Map<string, SymbolMetrics>();
  for (const symbol of symbolNodes) {
    metrics.set(symbol.id, symbolEntry(callGraph, symbol.id, symbol.name, symbol.file, pageRank, betweenness));
  }

  callGraph.forEachNode((nodeId: string, attrs: Record<string, unknown>) => {
    if (metrics.has(nodeId)) return;
    metrics.set(nodeId, symbolEntry(callGraph, nodeId, attrs.name as string, attrs.file as string, pageRank, betweenness));
  });

  return metrics;
}
