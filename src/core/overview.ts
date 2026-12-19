import type { AnalysisMode, CallGraphPrecision, CodebaseGraph } from "../types/index.js";

export interface OverviewResult {
  totalFiles: number;
  totalFunctions: number;
  totalDependencies: number;
  modules: Array<{ path: string; files: number; loc: number; avgCoupling: string; cohesion: number }>;
  topDependedFiles: string[];
  metrics: { avgLOC: number; maxDepth: number; circularDeps: number };
  analysis: {
    mode: AnalysisMode;
    callGraphPrecision: CallGraphPrecision;
    fullProgramFileLimit: number;
  };
}

export function computeOverview(graph: CodebaseGraph): OverviewResult {
  const modules = [...graph.moduleMetrics.values()].map((m) => ({
    path: m.path,
    files: m.files,
    loc: m.loc,
    avgCoupling: m.cohesion < 0.4 ? "HIGH" : m.cohesion < 0.7 ? "MEDIUM" : "LOW",
    cohesion: m.cohesion,
  }));

  const topDepended = [...graph.fileMetrics.entries()]
    .sort(([, a], [, b]) => b.fanIn - a.fanIn)
    .slice(0, 5)
    .map(([path, m]) => `${path} (${m.fanIn} dependents)`);

  const maxDepth = graph.nodes
    .filter((n) => n.type === "file")
    .reduce((max, n) => Math.max(max, n.path.split("/").length), 0);

  return {
    totalFiles: graph.stats.totalFiles,
    totalFunctions: graph.stats.totalFunctions,
    totalDependencies: graph.stats.totalDependencies,
    modules: modules.sort((a, b) => b.files - a.files),
    topDependedFiles: topDepended,
    metrics: {
      avgLOC: Math.round(
        graph.nodes.filter((n) => n.type === "file").reduce((sum, n) => sum + n.loc, 0) /
          graph.stats.totalFiles
      ),
      maxDepth,
      circularDeps: graph.stats.circularDeps.length,
    },
    analysis: {
      mode: graph.stats.analysisMode,
      callGraphPrecision: graph.stats.callGraphPrecision,
      fullProgramFileLimit: graph.stats.fullProgramFileLimit,
    },
  };
}
