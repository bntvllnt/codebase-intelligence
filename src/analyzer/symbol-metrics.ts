import type Graph from "graphology";
import pagerank from "graphology-metrics/centrality/pagerank.js";
import type { BuiltGraph } from "../graph/index.js";
import type { SymbolMetrics } from "../types/index.js";
import { computeBetweenness, scoreOf } from "./centrality.js";

function computeSymbolPageRank(callGraph: Graph): Map<string, number> {
  const result = new Map<string, number>();
  if (callGraph.order === 0) return result;
  for (const [node, score] of Object.entries(pagerank(callGraph, { alpha: 0.85, getEdgeWeight: null }))) {
    result.set(node, score);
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
    fanIn: callGraph.inDegree(id),
    fanOut: callGraph.outDegree(id),
    pageRank: scoreOf(pageRank, id),
    betweenness: scoreOf(betweenness, id),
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
