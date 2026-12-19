import type { CodebaseGraph, FileMetrics } from "../types/index.js";
import { computeRiskScore } from "../health/scoring.js";

export interface HotspotEntry {
  path: string;
  score: number;
  reason: string;
}

export interface HotspotsResult {
  metric: string;
  hotspots: HotspotEntry[];
  summary: string;
}

export const HOTSPOT_METRICS = [
  "coupling",
  "pagerank",
  "fan_in",
  "fan_out",
  "betweenness",
  "tension",
  "escape_velocity",
  "churn",
  "complexity",
  "cognitive_complexity",
  "blast_radius",
  "coverage",
  "risk",
] as const;

type FileScore = Pick<HotspotEntry, "score" | "reason">;
type FileScorer = (metrics: FileMetrics, loc: number) => FileScore;

const TEST_EXCLUDED_METRICS: ReadonlySet<string> = new Set(["coverage", "coupling", "risk"]);

const UNKNOWN_METRIC_SCORE: FileScorer = () => ({ score: 0, reason: "" });

function cognitiveOf(metrics: FileMetrics): number {
  return metrics.cognitiveComplexity ?? metrics.cyclomaticComplexity;
}

const FILE_SCORERS: ReadonlyMap<string, FileScorer> = new Map<string, FileScorer>([
  ["coupling", (m) => ({ score: m.coupling, reason: `fan-in: ${m.fanIn}, fan-out: ${m.fanOut}` })],
  ["pagerank", (m) => ({ score: m.pageRank, reason: `${m.fanIn} dependents` })],
  ["fan_in", (m) => ({ score: m.fanIn, reason: `${m.fanIn} files import this` })],
  ["fan_out", (m) => ({ score: m.fanOut, reason: `imports ${m.fanOut} files` })],
  ["betweenness", (m) => ({
    score: m.betweenness,
    reason: m.isBridge ? "bridge between clusters" : "on many shortest paths",
  })],
  ["tension", (m) => ({
    score: m.tension,
    reason: m.tension > 0 ? "pulled by multiple modules" : "no tension",
  })],
  ["churn", (m) => ({ score: m.churn, reason: `${m.churn} commits touching this file` })],
  ["complexity", (m) => ({
    score: m.cyclomaticComplexity,
    reason: `avg cyclomatic complexity: ${m.cyclomaticComplexity.toFixed(1)}`,
  })],
  ["cognitive_complexity", (m) => ({
    score: cognitiveOf(m),
    reason: `avg cognitive complexity: ${cognitiveOf(m).toFixed(1)}`,
  })],
  ["blast_radius", (m) => ({
    score: m.blastRadius,
    reason: `${m.blastRadius} transitive dependents affected if changed`,
  })],
  ["coverage", (m) => ({
    score: m.hasTests ? 0 : 1,
    reason: m.hasTests ? `tested (${m.testFile})` : "no test file found",
  })],
  ["risk", (m, loc) => ({
    score: computeRiskScore({ loc, coverage: m.hasTests ? 1 : 0, metrics: m }),
    reason: `complexity ${m.cyclomaticComplexity.toFixed(1)} / cognitive ${cognitiveOf(m).toFixed(1)} x churn ${m.churn} x coupling ${m.coupling.toFixed(2)} x size ${loc}`,
  })],
]);

function scoreModules(graph: CodebaseGraph): HotspotEntry[] {
  return [...graph.moduleMetrics.values()].map((mod) => ({
    path: mod.path,
    score: mod.escapeVelocity,
    reason: `${mod.dependedBy.length} modules depend on it, ${mod.externalDeps} external deps`,
  }));
}

function scoreFiles(graph: CodebaseGraph, metric: string): HotspotEntry[] {
  const scorer = FILE_SCORERS.get(metric) ?? UNKNOWN_METRIC_SCORE;
  const skipTestFiles = TEST_EXCLUDED_METRICS.has(metric);
  const locByPath = new Map(
    graph.nodes.filter((node) => node.type === "file").map((node) => [node.path, node.loc]),
  );

  const scored: HotspotEntry[] = [];
  for (const [filePath, metrics] of graph.fileMetrics) {
    if (skipTestFiles && metrics.isTestFile) continue;
    scored.push({ path: filePath, ...scorer(metrics, locByPath.get(filePath) ?? 0) });
  }
  return scored;
}

function summarizeHotspots(metric: string, hotspots: readonly HotspotEntry[]): string {
  if (hotspots.length === 0) return `No significant ${metric} hotspots found.`;
  const top = hotspots[0];
  return `Top ${metric} hotspot: ${top.path} (${top.score.toFixed(2)}). ${top.reason}.`;
}

/**
 * Rank files (or modules, for `escape_velocity`) by a metric.
 *
 * @param graph - Analyzed codebase graph.
 * @param metric - One of {@link HOTSPOT_METRICS}; unknown metrics score every file 0.
 * @param limit - Maximum entries to return (default 10).
 * @returns Top entries by descending score plus a one-line summary.
 */
export function computeHotspots(
  graph: CodebaseGraph,
  metric: string,
  limit?: number,
): HotspotsResult {
  const scored = metric === "escape_velocity" ? scoreModules(graph) : scoreFiles(graph, metric);
  const hotspots = scored.sort((a, b) => b.score - a.score).slice(0, limit ?? 10);
  return { metric, hotspots, summary: summarizeHotspots(metric, hotspots) };
}
