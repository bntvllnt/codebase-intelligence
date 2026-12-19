import type Graph from "graphology";
import type {
  DeepModule,
  FileMetrics,
  ForceAnalysis,
  GraphNode,
  LocalityRisk,
  ModuleMetrics,
  ParsedFile,
  SeamCandidate,
  ShallowModule,
  TensionFile,
} from "../types/index.js";
import { isTestFilePath } from "./modules.js";

interface ModuleProfile {
  module: ModuleMetrics;
  fileCount: number;
  exportCount: number;
  loc: number;
  exportsPerFile: number;
  locPerExport: number;
  dependedByModules: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function sumExportStats(files: GraphNode[], parsedByPath: ReadonlyMap<string, ParsedFile>): { exportCount: number; loc: number } {
  let exportCount = 0;
  let loc = 0;
  for (const file of files) {
    loc += file.loc;
    exportCount += parsedByPath.get(file.id)?.exports.length ?? 0;
  }
  return { exportCount, loc };
}

function dependentModuleCountForModule(modulePath: string, graph: Graph): number {
  const dependents = new Set<string>();

  graph.forEachNode((nodeId: string, attrs: Record<string, unknown>) => {
    if (attrs.type !== "file") return;
    if ((attrs.module as string) !== modulePath) return;

    for (const neighbor of graph.inNeighbors(nodeId)) {
      if (graph.getNodeAttribute(neighbor, "type") !== "file") continue;
      const neighborModule = graph.getNodeAttribute(neighbor, "module") as string;
      if (neighborModule !== modulePath) dependents.add(neighborModule);
    }
  });

  return dependents.size;
}

function profileModule(
  graph: Graph,
  module: ModuleMetrics,
  files: GraphNode[],
  parsedByPath: ReadonlyMap<string, ParsedFile>,
): ModuleProfile | null {
  const nonTestFiles = files.filter((file) => !isTestFilePath(file.id));
  if (nonTestFiles.length === 0) return null;

  const { exportCount, loc } = sumExportStats(nonTestFiles, parsedByPath);
  return {
    module,
    fileCount: nonTestFiles.length,
    exportCount,
    loc,
    exportsPerFile: exportCount / nonTestFiles.length,
    locPerExport: exportCount > 0 ? loc / exportCount : loc,
    dependedByModules: dependentModuleCountForModule(module.path, graph),
  };
}

function asShallowModule(profile: ModuleProfile): ShallowModule | null {
  const { module, fileCount, exportCount, exportsPerFile, locPerExport, dependedByModules } = profile;
  const isShallow =
    exportCount >= fileCount * 2
    && locPerExport <= 20
    && module.cohesion <= 0.5
    && dependedByModules <= 1;
  if (!isShallow) return null;

  return {
    module: module.path,
    files: fileCount,
    exports: exportCount,
    exportsPerFile: round2(exportsPerFile),
    cohesion: module.cohesion,
    locPerExport: round2(locPerExport),
    evidence: `${exportCount} exports across ${fileCount} file(s), ${locPerExport.toFixed(1)} LOC/export, cohesion ${module.cohesion.toFixed(2)}`,
  };
}

function asDeepModule(profile: ModuleProfile): DeepModule | null {
  const { module, fileCount, exportCount, loc, exportsPerFile, locPerExport, dependedByModules } = profile;
  const isDeep =
    exportCount > 0
    && exportCount <= fileCount
    && locPerExport >= 25
    && dependedByModules >= 1
    && module.cohesion >= 0.5;
  if (!isDeep) return null;

  return {
    module: module.path,
    files: fileCount,
    exports: exportCount,
    exportsPerFile: round2(exportsPerFile),
    locPerExport: round2(locPerExport),
    dependedByModules,
    evidence: `${exportCount} exports hide ${loc} LOC across ${fileCount} file(s); reused by ${dependedByModules} module(s)`,
  };
}

function asModuleSeam(profile: ModuleProfile): SeamCandidate | null {
  const { module, exportCount, dependedByModules } = profile;
  if (exportCount <= 0 || dependedByModules < 2) return null;

  return {
    target: module.path,
    scope: "module",
    exposedSymbols: exportCount,
    fanIn: dependedByModules,
    dependentModules: dependedByModules,
    evidence: `${exportCount} exported symbol(s) used across ${dependedByModules} dependent module(s)`,
  };
}

function localityKind(
  tensionInfo: TensionFile | undefined,
  metrics: FileMetrics,
  pulledByModuleCount: number,
): LocalityRisk["kind"] | null {
  if (tensionInfo && metrics.blastRadius >= 2) return "ripple-zone";
  if (metrics.isBridge && metrics.blastRadius >= 2) return "bridge-blast";
  if (pulledByModuleCount >= 2 && metrics.blastRadius >= 1) return "concept-spread";
  return null;
}

function asLocalityRisk(
  file: GraphNode,
  metrics: FileMetrics,
  tensionInfo: TensionFile | undefined,
  pulledByModuleCount: number,
): LocalityRisk | null {
  const kind = localityKind(tensionInfo, metrics, pulledByModuleCount);
  if (!kind) return null;

  return {
    file: file.id,
    kind,
    tension: metrics.tension,
    blastRadius: metrics.blastRadius,
    isBridge: metrics.isBridge,
    pulledByModuleCount,
    evidence: `blast radius ${metrics.blastRadius}, tension ${metrics.tension.toFixed(2)}, bridge=${String(metrics.isBridge)}`,
  };
}

function asFileSeam(
  file: GraphNode,
  metrics: FileMetrics,
  exposedSymbols: number,
  dependentModules: number,
): SeamCandidate | null {
  if (exposedSymbols <= 0 || dependentModules < 2 || metrics.fanIn < 2) return null;

  return {
    target: file.id,
    scope: "file",
    exposedSymbols,
    fanIn: metrics.fanIn,
    dependentModules,
    evidence: `${exposedSymbols} exported symbol(s), fan-in ${metrics.fanIn}, pulled by ${dependentModules} module(s)`,
  };
}

/**
 * Classifies each module as shallow (many small exports, little reuse), deep (few exports hiding a lot of code that others reuse)
 * and/or a module-level seam (exports used across at least two dependent modules). Test files are ignored.
 * @param graph - File dependency graph.
 * @param moduleMetrics - Metrics per module path.
 * @param moduleFiles - File nodes per module path.
 * @param parsedByPath - Parsed files keyed by relative path.
 * @returns Unsorted candidate lists in module order.
 */
export function computeModuleShapes(
  graph: Graph,
  moduleMetrics: Map<string, ModuleMetrics>,
  moduleFiles: Map<string, GraphNode[]>,
  parsedByPath: ReadonlyMap<string, ParsedFile>,
): Pick<ForceAnalysis, "shallowModules" | "deepModules" | "seamCandidates"> {
  const shallowModules: ShallowModule[] = [];
  const deepModules: DeepModule[] = [];
  const seamCandidates: SeamCandidate[] = [];

  for (const module of moduleMetrics.values()) {
    const profile = profileModule(graph, module, moduleFiles.get(module.path) ?? [], parsedByPath);
    if (!profile) continue;

    const shallow = asShallowModule(profile);
    if (shallow) shallowModules.push(shallow);
    const deep = asDeepModule(profile);
    if (deep) deepModules.push(deep);
    const seam = asModuleSeam(profile);
    if (seam) seamCandidates.push(seam);
  }

  return { shallowModules, deepModules, seamCandidates };
}

/**
 * Finds files where a change would ripple widely (locality risks) and file-level seams.
 * @param fileNodes - File nodes to inspect.
 * @param fileMetrics - Per-file metrics with blast radius, bridge flag and fan-in.
 * @param parsedByPath - Parsed files keyed by relative path.
 * @param tensionFiles - Tension files from force analysis.
 * @returns Unsorted locality risks and file-scope seam candidates in file order.
 */
export function computeFileRisks(
  fileNodes: GraphNode[],
  fileMetrics: Map<string, FileMetrics>,
  parsedByPath: ReadonlyMap<string, ParsedFile>,
  tensionFiles: TensionFile[],
): Pick<ForceAnalysis, "localityRisks" | "seamCandidates"> {
  const localityRisks: LocalityRisk[] = [];
  const seamCandidates: SeamCandidate[] = [];

  for (const file of fileNodes) {
    const metrics = fileMetrics.get(file.id);
    if (!metrics) continue;

    const tensionInfo = tensionFiles.find((item) => item.file === file.id);
    const pulledByModuleCount = tensionInfo?.pulledBy.length ?? 0;
    const exposedSymbols = parsedByPath.get(file.id)?.exports.length ?? 0;

    const risk = asLocalityRisk(file, metrics, tensionInfo, pulledByModuleCount);
    if (risk) localityRisks.push(risk);
    const seam = asFileSeam(file, metrics, exposedSymbols, pulledByModuleCount);
    if (seam) seamCandidates.push(seam);
  }

  return { localityRisks, seamCandidates };
}
