import type { CodebaseGraph } from "../types/index.js";
import { buildNodeById } from "./graph-lookup.js";

export interface ModuleStructureResult {
  modules: Array<{
    path: string; files: number; loc: number; exports: number;
    internalDeps: number; externalDeps: number; cohesion: number;
    escapeVelocity: number; dependsOn: string[]; dependedBy: string[];
  }>;
  crossModuleDeps: Array<{ from: string; to: string; weight: number }>;
  circularDeps: Array<{ cycle: string[][]; severity: string }>;
}

export function computeModuleStructure(graph: CodebaseGraph): ModuleStructureResult {
  const modules = [...graph.moduleMetrics.values()].map((m) => ({
    path: m.path, files: m.files, loc: m.loc, exports: m.exports,
    internalDeps: m.internalDeps, externalDeps: m.externalDeps,
    cohesion: m.cohesion, escapeVelocity: m.escapeVelocity,
    dependsOn: m.dependsOn, dependedBy: m.dependedBy,
  }));

  const nodeById = buildNodeById(graph);
  const crossMap = new Map<string, { from: string; to: string; weight: number }>();
  for (const edge of graph.edges) {
    const sourceNode = nodeById.get(edge.source);
    const targetNode = nodeById.get(edge.target);
    if (!sourceNode || !targetNode || sourceNode.module === targetNode.module) continue;
    const key = `${sourceNode.module}\0${targetNode.module}`;
    const existing = crossMap.get(key);
    if (existing) existing.weight++;
    else crossMap.set(key, { from: sourceNode.module, to: targetNode.module, weight: 1 });
  }

  const crossModuleDeps = [...crossMap.values()];

  return {
    modules: modules.sort((a, b) => b.files - a.files),
    crossModuleDeps: crossModuleDeps.sort((a, b) => b.weight - a.weight),
    circularDeps: graph.stats.circularDeps.map((cycle) => ({
      cycle: [cycle],
      severity: cycle.length > 3 ? "HIGH" : "LOW",
    })),
  };
}

export interface GroupsResult {
  groups: Array<{ rank: number; name: string; files: number; loc: number; importance: string; coupling: { total: number; fanIn: number; fanOut: number } }>;
}

export function computeGroups(graph: CodebaseGraph): GroupsResult {
  return {
    groups: graph.groups.map((g, i) => ({
      rank: i + 1,
      name: g.name.toUpperCase(),
      files: g.files,
      loc: g.loc,
      importance: `${(g.importance * 100).toFixed(1)}%`,
      coupling: { total: g.fanIn + g.fanOut, fanIn: g.fanIn, fanOut: g.fanOut },
    })),
  };
}

export interface ClustersResult {
  clusters: Array<{ id: string; name: string; files: string[]; fileCount: number; cohesion: number }>;
  totalClusters: number;
}

export function computeClusters(
  graph: CodebaseGraph,
  minFiles?: number,
): ClustersResult {
  let clusters = graph.clusters;
  if (minFiles) {
    clusters = clusters.filter((c) => c.files.length >= minFiles);
  }

  return {
    clusters: clusters.map((c) => ({
      id: c.id, name: c.name, files: c.files,
      fileCount: c.files.length, cohesion: c.cohesion,
    })),
    totalClusters: graph.clusters.length,
  };
}
