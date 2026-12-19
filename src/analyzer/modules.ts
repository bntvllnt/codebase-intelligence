import type Graph from "graphology";
import { cloudGroup } from "../cloud-group.js";
import type { FileMetrics, GraphNode, GroupMetrics, ModuleMetrics } from "../types/index.js";

const GROUP_COLORS = [
  "#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c",
  "#0891b2", "#ca8a04", "#e11d48", "#4f46e5", "#059669",
  "#7c3aed", "#db2777", "#0d9488", "#d97706", "#6366f1",
  "#be123c", "#15803d", "#a855f7", "#f97316", "#0284c7",
];

interface ModuleTally {
  internalDeps: number;
  externalDeps: number;
  totalLoc: number;
  totalExports: number;
  dependsOn: Set<string>;
  dependedBy: Set<string>;
}

interface GroupTotals {
  files: number;
  loc: number;
  pr: number;
  fanIn: number;
  fanOut: number;
}

/** True for `.test.`/`.spec.` files and anything under `__tests__/`. */
export function isTestFilePath(fileId: string): boolean {
  return fileId.includes(".test.") || fileId.includes(".spec.") || fileId.includes("__tests__/");
}

/**
 * Groups file nodes by their module path, keeping first-seen order.
 * @param fileNodes - File nodes from the built graph.
 * @returns Files per module path.
 */
export function groupFilesByModule(fileNodes: GraphNode[]): Map<string, GraphNode[]> {
  const modules = new Map<string, GraphNode[]>();
  for (const node of fileNodes) {
    const existing = modules.get(node.module) ?? [];
    existing.push(node);
    modules.set(node.module, existing);
  }
  return modules;
}

function tallyOutgoing(graph: Graph, fileId: string, fileIds: ReadonlySet<string>, tally: ModuleTally): void {
  for (const neighbor of graph.outNeighbors(fileId)) {
    if (graph.getNodeAttribute(neighbor, "type") !== "file") continue;
    if (fileIds.has(neighbor)) {
      tally.internalDeps++;
      continue;
    }
    tally.externalDeps++;
    tally.dependsOn.add(graph.getNodeAttribute(neighbor, "module") as string);
  }
}

function tallyIncoming(graph: Graph, fileId: string, fileIds: ReadonlySet<string>, tally: ModuleTally): void {
  for (const neighbor of graph.inNeighbors(fileId)) {
    if (graph.getNodeAttribute(neighbor, "type") !== "file") continue;
    if (!fileIds.has(neighbor)) {
      tally.dependedBy.add(graph.getNodeAttribute(neighbor, "module") as string);
    }
  }
}

function tallyModule(graph: Graph, files: GraphNode[]): ModuleTally {
  const fileIds = new Set(files.map((f) => f.id));
  const tally: ModuleTally = {
    internalDeps: 0,
    externalDeps: 0,
    totalLoc: 0,
    totalExports: 0,
    dependsOn: new Set<string>(),
    dependedBy: new Set<string>(),
  };

  for (const file of files) {
    tally.totalLoc += file.loc;
    tally.totalExports += (graph.getNodeAttribute(file.id, "exportCount") as number | undefined) ?? 0;
    tallyOutgoing(graph, file.id, fileIds, tally);
    tallyIncoming(graph, file.id, fileIds, tally);
  }
  return tally;
}

function summarizeModule(modulePath: string, files: GraphNode[], tally: ModuleTally, moduleCount: number): ModuleMetrics {
  const totalDeps = tally.internalDeps + tally.externalDeps;
  const cohesion = totalDeps === 0 ? 1 : tally.internalDeps / totalDeps;

  const externalUseCount = tally.dependedBy.size;
  const escapeVelocity =
    tally.externalDeps === 0 && externalUseCount > 0
      ? Math.min(1, externalUseCount / (moduleCount - 1))
      : 0;

  return {
    path: modulePath,
    files: files.length,
    loc: tally.totalLoc,
    exports: tally.totalExports,
    internalDeps: tally.internalDeps,
    externalDeps: tally.externalDeps,
    cohesion: Math.round(cohesion * 100) / 100,
    escapeVelocity: Math.round(escapeVelocity * 100) / 100,
    dependsOn: [...tally.dependsOn],
    dependedBy: [...tally.dependedBy],
  };
}

/**
 * Per-module cohesion, escape velocity, LOC and dependency sets.
 * @param graph - File dependency graph.
 * @param fileNodes - File nodes to group into modules.
 * @returns Metrics per module path.
 */
export function computeModuleMetrics(graph: Graph, fileNodes: GraphNode[]): Map<string, ModuleMetrics> {
  const modules = groupFilesByModule(fileNodes);
  const moduleMetrics = new Map<string, ModuleMetrics>();
  for (const [modulePath, files] of modules) {
    moduleMetrics.set(modulePath, summarizeModule(modulePath, files, tallyModule(graph, files), modules.size));
  }
  return moduleMetrics;
}

function aggregateGroups(fileNodes: GraphNode[], fileMetrics: Map<string, FileMetrics>): Map<string, GroupTotals> {
  const totals = new Map<string, GroupTotals>();
  for (const node of fileNodes) {
    const group = cloudGroup(node.module);
    const existing = totals.get(group) ?? { files: 0, loc: 0, pr: 0, fanIn: 0, fanOut: 0 };
    const metrics = fileMetrics.get(node.id);
    existing.files++;
    existing.loc += node.loc;
    existing.pr += metrics?.pageRank ?? 0;
    existing.fanIn += metrics?.fanIn ?? 0;
    existing.fanOut += metrics?.fanOut ?? 0;
    totals.set(group, existing);
  }
  return totals;
}

/**
 * Cloud-level group aggregates, most important (summed PageRank) first, each with a legend color.
 * @param fileNodes - File nodes to aggregate.
 * @param fileMetrics - Per-file metrics supplying PageRank and fan counts.
 * @returns One entry per group.
 */
export function computeGroups(fileNodes: GraphNode[], fileMetrics: Map<string, FileMetrics>): GroupMetrics[] {
  return [...aggregateGroups(fileNodes, fileMetrics).entries()]
    .sort((a, b) => b[1].pr - a[1].pr)
    .map(([name, data], index) => ({
      name,
      files: data.files,
      loc: data.loc,
      importance: Math.round(data.pr * 10000) / 10000,
      fanIn: data.fanIn,
      fanOut: data.fanOut,
      color: GROUP_COLORS[index % GROUP_COLORS.length],
    }));
}
