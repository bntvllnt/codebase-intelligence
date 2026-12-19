import { detectCircularDeps } from "../graph/cycles.js";
import type { BuiltGraph } from "../graph/index.js";
import { getFullProgramFileLimit } from "../full-program-limit.js";
import { detectCommunities } from "../community/index.js";
import { traceProcesses } from "../process/index.js";
import type {
  AnalysisMode,
  CallGraphPrecision,
  CodebaseGraph,
  FileMetrics,
  GraphNode,
  ParsedFile,
  TensionFile,
} from "../types/index.js";
import { computeBetweenness, computePageRank } from "./centrality.js";
import { detectPackageEntrypoints } from "./entrypoints.js";
import { computeFileMetrics } from "./file-metrics.js";
import { computeForceAnalysis } from "./forces.js";
import { computeGroups, computeModuleMetrics } from "./modules.js";
import { computeSymbolMetrics } from "./symbol-metrics.js";

function indexByPath(parsedFiles: ParsedFile[] | undefined): Map<string, ParsedFile> {
  const parsedByPath = new Map<string, ParsedFile>();
  for (const file of parsedFiles ?? []) {
    parsedByPath.set(file.relativePath, file);
  }
  return parsedByPath;
}

function applyTension(fileMetrics: Map<string, FileMetrics>, tensionFiles: TensionFile[]): void {
  const tensionByFile = new Map(tensionFiles.map((tensionFile) => [tensionFile.file, tensionFile.tension]));
  for (const [file, metrics] of fileMetrics) {
    metrics.tension = tensionByFile.get(file) ?? metrics.tension;
  }
}

function buildStats(built: BuiltGraph, fileNodes: GraphNode[], analysisMode: AnalysisMode): CodebaseGraph["stats"] {
  const callGraphPrecision: CallGraphPrecision = analysisMode === "ast-only" ? "syntax-only" : "type-resolved";
  return {
    totalFiles: fileNodes.length,
    totalFunctions: built.nodes.filter((n) => n.type === "function" || n.type === "class").length,
    totalDependencies: built.edges.length,
    circularDeps: detectCircularDeps(built.graph),
    analysisMode,
    callGraphPrecision,
    fullProgramFileLimit: getFullProgramFileLimit(),
  };
}

/**
 * Runs the full analysis pipeline over a built graph: per-file, module, group, force and symbol metrics, then process tracing and clustering.
 * @param built - File and call graphs from `buildGraph`.
 * @param parsedFiles - Parsed files supplying complexity, churn, test links and the analysis mode.
 * @returns The analyzed codebase graph.
 */
export function analyzeGraph(built: BuiltGraph, parsedFiles?: ParsedFile[]): CodebaseGraph {
  const { graph, nodes, edges } = built;
  const fileNodes = nodes.filter((n) => n.type === "file");
  const analysisMode: AnalysisMode = parsedFiles?.some((file) => file.analysisMode === "ast-only")
    ? "ast-only"
    : "full-program";
  const parsedByPath = indexByPath(parsedFiles);

  const betweennessScores = computeBetweenness(graph);
  const fileMetrics = computeFileMetrics(
    built,
    fileNodes,
    parsedByPath,
    detectPackageEntrypoints(parsedFiles),
    computePageRank(graph),
    betweennessScores,
  );
  const moduleMetrics = computeModuleMetrics(graph, fileNodes);
  const groups = computeGroups(fileNodes, fileMetrics);
  const forceAnalysis = computeForceAnalysis(graph, fileNodes, fileMetrics, moduleMetrics, betweennessScores, parsedByPath);
  applyTension(fileMetrics, forceAnalysis.tensionFiles);

  const partialGraph: CodebaseGraph = {
    nodes,
    edges,
    callEdges: built.callEdges,
    symbolNodes: built.symbolNodes,
    symbolMetrics: computeSymbolMetrics(built),
    fileMetrics,
    moduleMetrics,
    groups,
    processes: [],
    clusters: [],
    forceAnalysis,
    stats: buildStats(built, fileNodes, analysisMode),
  };

  partialGraph.processes = traceProcesses(partialGraph);
  partialGraph.clusters = detectCommunities(partialGraph);

  return partialGraph;
}
