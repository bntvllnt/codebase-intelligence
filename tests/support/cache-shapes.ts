import type { CodebaseGraph, FileMetrics, SymbolNode } from "../../src/types/index.js";

/** The metrics of `file`, failing the test when the real pipeline did not produce an entry for it. */
export function fileMetricsOf(graph: CodebaseGraph, file: string): FileMetrics {
  const metrics = graph.fileMetrics.get(file);
  if (!metrics) throw new Error(`no metrics for ${file}`);
  return metrics;
}

/** A copy of `metrics` the way an older cache holds it: without the optional cognitive complexity. */
export function withoutCognitiveComplexity(metrics: FileMetrics): FileMetrics {
  const legacy: FileMetrics = { ...metrics };
  delete legacy.cognitiveComplexity;
  return legacy;
}

/**
 * A pipeline graph re-shaped as an older cache imports it: file and symbol records predate cognitive complexity.
 * Every other value is the one the real pipeline computed.
 */
export function asOlderCache(graph: CodebaseGraph): CodebaseGraph {
  const fileMetrics = new Map<string, FileMetrics>();
  for (const [file, metrics] of graph.fileMetrics) fileMetrics.set(file, withoutCognitiveComplexity(metrics));
  const symbolNodes = graph.symbolNodes.map((symbol) => {
    const legacy: SymbolNode = { ...symbol };
    delete legacy.cognitiveComplexity;
    return legacy;
  });
  return { ...graph, fileMetrics, symbolNodes };
}

/** A pipeline graph whose file node for `file` is gone while its metrics entry remains, as in a damaged cache. */
export function withoutFileNode(graph: CodebaseGraph, file: string): CodebaseGraph {
  return { ...graph, nodes: graph.nodes.filter((node) => node.id !== file) };
}
