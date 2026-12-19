import type { CodebaseGraph } from "../types/index.js";
import { buildNodeById } from "./graph-lookup.js";
import type { OpportunityConfidence } from "./opportunity-types.js";

export interface DeadExportsResult {
  totalDeadExports: number;
  files: Array<{
    path: string;
    module: string;
    deadExports: string[];
    totalExports: number;
    confidence: OpportunityConfidence;
    isPackageEntrypoint: boolean;
    packageEntrypointReason: string;
  }>;
  summary: string;
}

type DeadExportFile = DeadExportsResult["files"][number];

const CONFIDENCE_RANK: Record<OpportunityConfidence, number> = { high: 3, medium: 2, low: 1 };

function collectDeadExportFiles(graph: CodebaseGraph, module: string | undefined): DeadExportFile[] {
  const nodeById = buildNodeById(graph);
  const files: DeadExportFile[] = [];

  for (const [filePath, metrics] of graph.fileMetrics) {
    if (metrics.deadExports.length === 0) continue;
    const node = nodeById.get(filePath);
    if (!node || (module && node.module !== module)) continue;
    files.push({
      path: filePath,
      module: node.module,
      deadExports: metrics.deadExports,
      totalExports: metrics.totalExports,
      confidence: metrics.isPackageEntrypoint ? "low" : "high",
      isPackageEntrypoint: metrics.isPackageEntrypoint,
      packageEntrypointReason: metrics.packageEntrypointReason,
    });
  }
  return files;
}

/**
 * Find exports that no other file imports.
 *
 * @param graph - Analyzed codebase graph.
 * @param module - Restrict results to one module path.
 * @param limit - Maximum files to return (default 20).
 * @returns Files with dead exports, ranked by confidence then count, plus a summary.
 */
export function computeDeadExports(
  graph: CodebaseGraph,
  module?: string,
  limit?: number,
): DeadExportsResult {
  const deadFiles = collectDeadExportFiles(graph, module);
  deadFiles.sort((a, b) =>
    CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] || b.deadExports.length - a.deadExports.length,
  );
  const totalDead = deadFiles.reduce((sum, file) => sum + file.deadExports.length, 0);
  const files = deadFiles.slice(0, limit ?? 20);

  return {
    totalDeadExports: totalDead,
    files,
    summary: totalDead > 0
      ? `${totalDead} unused exports across ${files.length} files. Consider removing to reduce API surface.`
      : "No dead exports found.",
  };
}
