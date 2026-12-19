import type Graph from "graphology";
import type { BuiltGraph } from "../graph/index.js";
import type { FileMetrics, GraphNode, ParsedFile } from "../types/index.js";

interface FileMetricContext {
  built: BuiltGraph;
  parsedByPath: ReadonlyMap<string, ParsedFile>;
  packageEntrypoints: ReadonlyMap<string, string>;
  pageRanks: ReadonlyMap<string, number>;
  betweenness: ReadonlyMap<string, number>;
  consumed: ReadonlyMap<string, ReadonlySet<string>>;
}

function markConsumed(consumed: Map<string, Set<string>>, file: string, symbols: Iterable<string>): void {
  const existing = consumed.get(file) ?? new Set<string>();
  for (const symbol of symbols) existing.add(symbol);
  consumed.set(file, existing);
}

function collectConsumedSymbols(built: BuiltGraph): Map<string, Set<string>> {
  const consumed = new Map<string, Set<string>>();
  for (const edge of built.edges) {
    markConsumed(consumed, edge.target, edge.symbols);
  }

  for (const callEdge of built.callEdges) {
    const separatorIndex = callEdge.target.indexOf("::");
    if (separatorIndex === -1) continue;
    const targetFile = callEdge.target.substring(0, separatorIndex);
    const rawSymbol = callEdge.calleeSymbol;
    const consumedName = rawSymbol.includes(".") ? rawSymbol.split(".")[0] : rawSymbol;
    markConsumed(consumed, targetFile, [consumedName]);
  }
  return consumed;
}

function countTransitiveDependents(graph: Graph, start: string): number {
  const visited = new Set<string>();
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    for (const dependent of graph.inNeighbors(queue[head])) {
      if (graph.getNodeAttribute(dependent, "type") !== "file") continue;
      if (visited.has(dependent)) continue;
      visited.add(dependent);
      queue.push(dependent);
    }
  }
  return visited.size;
}

function couplingOf(fanIn: number, fanOut: number): number {
  return fanOut === 0 && fanIn === 0 ? 0 : fanOut / (Math.max(fanIn, 1) + fanOut);
}

function averageComplexity(parsed: ParsedFile | undefined): number {
  if (!parsed || parsed.exports.length === 0) return 1;
  return parsed.exports.reduce((sum, e) => sum + e.complexity, 0) / parsed.exports.length;
}

function averageCognitiveComplexity(parsed: ParsedFile | undefined): number {
  if (!parsed || parsed.exports.length === 0) return 0;
  return parsed.exports.reduce((sum, e) => sum + (e.cognitiveComplexity ?? e.complexity), 0) / parsed.exports.length;
}

function findDeadExports(parsed: ParsedFile | undefined, consumed: ReadonlySet<string>): string[] {
  if (!parsed) return [];
  return parsed.exports.filter((e) => !e.isDefault && !consumed.has(e.name)).map((e) => e.name);
}

function buildFileMetrics(node: GraphNode, context: FileMetricContext): FileMetrics {
  const { graph } = context.built;
  const fanIn = graph.inDegree(node.id);
  const fanOut = graph.outDegree(node.id);
  const betweenness = context.betweenness.get(node.id) ?? 0;
  const parsed = context.parsedByPath.get(node.id);
  const packageEntrypointReason = context.packageEntrypoints.get(node.id) ?? "";

  return {
    pageRank: context.pageRanks.get(node.id) ?? 0,
    betweenness,
    fanIn,
    fanOut,
    coupling: couplingOf(fanIn, fanOut),
    tension: 0,
    isBridge: betweenness > 0.1,
    churn: parsed?.churn ?? 0,
    cyclomaticComplexity: Math.round(averageComplexity(parsed) * 100) / 100,
    cognitiveComplexity: Math.round(averageCognitiveComplexity(parsed) * 100) / 100,
    blastRadius: countTransitiveDependents(graph, node.id),
    deadExports: findDeadExports(parsed, context.consumed.get(node.id) ?? new Set<string>()),
    totalExports: parsed?.exports.filter((e) => !e.isDefault).length ?? 0,
    isPackageEntrypoint: packageEntrypointReason.length > 0,
    packageEntrypointReason,
    hasTests: parsed?.testFile !== undefined,
    testFile: parsed?.testFile ?? "",
    isTestFile: parsed?.isTestFile ?? false,
  };
}

/**
 * Per-file metrics: fan-in/out, coupling, centrality, complexity, dead exports, blast radius and test linkage.
 * Tension starts at 0 and is filled in later from force analysis.
 * @param built - Built file and call graphs.
 * @param fileNodes - File nodes to measure.
 * @param parsedByPath - Parsed files keyed by relative path.
 * @param packageEntrypoints - Output of `detectPackageEntrypoints`.
 * @param pageRanks - File PageRank scores.
 * @param betweenness - File betweenness scores.
 * @returns Metrics per file id, in `fileNodes` order.
 */
export function computeFileMetrics(
  built: BuiltGraph,
  fileNodes: GraphNode[],
  parsedByPath: ReadonlyMap<string, ParsedFile>,
  packageEntrypoints: ReadonlyMap<string, string>,
  pageRanks: ReadonlyMap<string, number>,
  betweenness: ReadonlyMap<string, number>,
): Map<string, FileMetrics> {
  const context: FileMetricContext = {
    built,
    parsedByPath,
    packageEntrypoints,
    pageRanks,
    betweenness,
    consumed: collectConsumedSymbols(built),
  };

  const fileMetrics = new Map<string, FileMetrics>();
  for (const node of fileNodes) {
    fileMetrics.set(node.id, buildFileMetrics(node, context));
  }
  return fileMetrics;
}
