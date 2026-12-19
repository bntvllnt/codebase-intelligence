import type Graph from "graphology";
import path from "path";
import type {
  BridgeFile,
  ExtractionCandidate,
  FileMetrics,
  ForceAnalysis,
  GraphNode,
  ModuleMetrics,
  ParsedFile,
  TensionFile,
} from "../types/index.js";
import { computeFileRisks, computeModuleShapes } from "./module-shape.js";
import { groupFilesByModule, isTestFilePath } from "./modules.js";

type CohesionVerdict = ForceAnalysis["moduleCohesion"][number]["verdict"];
type ModulePulls = TensionFile["pulledBy"];

interface ModulePull {
  strength: number;
  symbols: string[];
}

function isTypeHubFile(fileId: string): boolean {
  const basename = path.basename(fileId);
  const dirBasename = path.basename(path.dirname(fileId));
  if (basename === "types.ts" || basename === "constants.ts" || basename === "config.ts") return true;
  return basename === "index.ts" && dirBasename === "types";
}

function isEntryPointFile(fileId: string): boolean {
  const basename = path.basename(fileId);
  if (["cli.ts", "main.ts", "app.ts", "server.ts"].includes(basename)) return true;
  const dir = path.dirname(fileId);
  return basename === "index.ts" && (dir === "." || dir === "");
}

function cohesionVerdict(nonTestFileCount: number, cohesion: number): CohesionVerdict {
  if (nonTestFileCount <= 1) return "LEAF";
  if (cohesion >= 0.6) return "COHESIVE";
  return cohesion >= 0.4 ? "MODERATE" : "JUNK_DRAWER";
}

function classifyModules(
  moduleMetrics: Map<string, ModuleMetrics>,
  moduleFiles: Map<string, GraphNode[]>,
): ForceAnalysis["moduleCohesion"] {
  return [...moduleMetrics.values()].map((module) => {
    const files = moduleFiles.get(module.path) ?? [];
    const nonTestFileCount = files.filter((f) => !isTestFilePath(f.id)).length;
    return { ...module, verdict: cohesionVerdict(nonTestFileCount, module.cohesion) };
  });
}

function addOutboundPulls(graph: Graph, file: GraphNode, pulls: Map<string, ModulePull>): void {
  for (const neighbor of graph.outNeighbors(file.id)) {
    if (graph.getNodeAttribute(neighbor, "type") !== "file") continue;
    const neighborModule = graph.getNodeAttribute(neighbor, "module") as string;
    if (neighborModule === file.module) continue;

    const edgeAttrs = graph.getEdgeAttributes(file.id, neighbor);
    const existing = pulls.get(neighborModule) ?? { strength: 0, symbols: [] };
    existing.strength += (edgeAttrs.weight as number) || 1;
    const edgeSymbols = edgeAttrs.symbols as string[] | undefined;
    if (edgeSymbols) existing.symbols.push(...edgeSymbols);
    pulls.set(neighborModule, existing);
  }
}

function addInboundPulls(graph: Graph, file: GraphNode, pulls: Map<string, ModulePull>): void {
  for (const neighbor of graph.inNeighbors(file.id)) {
    if (graph.getNodeAttribute(neighbor, "type") !== "file") continue;
    const neighborModule = graph.getNodeAttribute(neighbor, "module") as string;
    if (neighborModule === file.module) continue;

    const existing = pulls.get(neighborModule) ?? { strength: 0, symbols: [] };
    existing.strength += 0.5;
    pulls.set(neighborModule, existing);
  }
}

function summarizePulls(pulls: Map<string, ModulePull>): ModulePulls {
  return [...pulls.entries()].map(([mod, data]) => ({
    module: mod,
    strength: Math.round(data.strength * 100) / 100,
    symbols: [...new Set(data.symbols)],
  }));
}

function pullEvenness(pulls: ModulePulls): number {
  const totalStrength = pulls.reduce((sum, p) => sum + p.strength, 0);
  const probs = pulls.map((p) => p.strength / totalStrength);
  const maxEntropy = Math.log(pulls.length);
  const entropy = -probs.reduce((sum, p) => sum + (p > 0 ? p * Math.log(p) : 0), 0);
  return maxEntropy > 0 ? Math.round((entropy / maxEntropy) * 100) / 100 : 0;
}

function byStrengthDescending(a: ModulePulls[number], b: ModulePulls[number]): number {
  return b.strength - a.strength;
}

function recommendSplit(file: GraphNode, pulls: ModulePulls): string {
  if (isTypeHubFile(file.id)) return "Type hub — split not recommended (design-intentional shared types)";
  if (isEntryPointFile(file.id)) return "Entry point — split not recommended (CLI/app entry point)";

  const topModules = pulls
    .sort(byStrengthDescending)
    .slice(0, 2)
    .map((p) => path.basename(p.module.replace(/\/$/, "")));
  return `Split into ${topModules.map((m) => `${m}-${path.basename(file.id)}`).join(" and ")}`;
}

function toTensionFile(file: GraphNode, tension: number, pulls: ModulePulls): TensionFile {
  const recommendation = recommendSplit(file, pulls);
  return {
    file: file.id,
    tension,
    pulledBy: pulls.sort(byStrengthDescending),
    recommendation,
  };
}

function tensionForFile(graph: Graph, file: GraphNode): TensionFile | null {
  const modulePulls = new Map<string, ModulePull>();
  addOutboundPulls(graph, file, modulePulls);
  addInboundPulls(graph, file, modulePulls);
  if (modulePulls.size < 2) return null;

  const pulls = summarizePulls(modulePulls);
  const tension = pullEvenness(pulls);
  return tension > 0.3 ? toTensionFile(file, tension, pulls) : null;
}

function findTensionFiles(graph: Graph, fileNodes: GraphNode[]): TensionFile[] {
  const tensionFiles: TensionFile[] = [];
  for (const file of fileNodes) {
    const tension = tensionForFile(graph, file);
    if (tension) tensionFiles.push(tension);
  }
  return tensionFiles;
}

function connectedModules(graph: Graph, file: GraphNode): Set<string> {
  const modules = new Set<string>();
  for (const neighbor of graph.neighbors(file.id)) {
    if (graph.getNodeAttribute(neighbor, "type") !== "file") continue;
    const mod = graph.getNodeAttribute(neighbor, "module") as string;
    if (mod !== file.module) modules.add(mod);
  }
  return modules;
}

function findBridgeFiles(graph: Graph, fileNodes: GraphNode[], betweennessScores: Map<string, number>): BridgeFile[] {
  const bridgeFiles: BridgeFile[] = [];
  for (const file of fileNodes) {
    const btwn = betweennessScores.get(file.id) ?? 0;
    if (btwn < 0.05) continue;

    const modules = connectedModules(graph, file);
    if (modules.size < 2) continue;

    bridgeFiles.push({
      file: file.id,
      betweenness: Math.round(btwn * 100) / 100,
      connects: [...modules],
      role: `Bridge between ${modules.size} otherwise-disconnected modules`,
    });
  }
  return bridgeFiles;
}

function findExtractionCandidates(moduleMetrics: Map<string, ModuleMetrics>): ExtractionCandidate[] {
  const candidates: ExtractionCandidate[] = [];
  for (const module of moduleMetrics.values()) {
    if (module.escapeVelocity < 0.5) continue;
    if (module.files < 1) continue;

    candidates.push({
      target: module.path,
      escapeVelocity: module.escapeVelocity,
      internalDeps: module.internalDeps,
      externalDeps: module.externalDeps,
      dependedByModules: module.dependedBy.length,
      recommendation: `Extract to standalone package — ${module.externalDeps === 0 ? "0 deps on host codebase" : `${module.externalDeps} deps to resolve`}`,
    });
  }
  return candidates;
}

function summarizeForces(
  moduleCohesion: ForceAnalysis["moduleCohesion"],
  tensionFiles: TensionFile[],
  extractionCandidates: ExtractionCandidate[],
  shallowModuleCount: number,
  localityRiskCount: number,
): string {
  const junkDrawers = moduleCohesion.filter((m) => m.verdict === "JUNK_DRAWER");
  const parts: string[] = [];
  if (junkDrawers.length > 0) {
    parts.push(`${junkDrawers.length} junk-drawer module(s) (${junkDrawers.map((m) => m.path).join(", ")})`);
  }
  if (tensionFiles.length > 0) {
    parts.push(`${tensionFiles.length} tension file(s) need splitting`);
  }
  if (extractionCandidates.length > 0) {
    parts.push(`${extractionCandidates.map((e) => e.target).join(", ")} ready for extraction`);
  }
  if (shallowModuleCount > 0) {
    parts.push(`${shallowModuleCount} shallow module candidate(s)`);
  }
  if (localityRiskCount > 0) {
    parts.push(`${localityRiskCount} locality risk(s)`);
  }
  if (parts.length === 0) {
    parts.push("Codebase architecture looks healthy. No major force imbalances detected.");
  }
  return parts.join(". ") + ".";
}

/**
 * Architecture force analysis: module cohesion verdicts, tension files, bridges, extraction candidates,
 * shallow/deep modules, seams, locality risks and a one-line summary. Every list is returned sorted most significant first.
 * @param graph - File dependency graph.
 * @param fileNodes - File nodes.
 * @param fileMetrics - Per-file metrics (blast radius, bridge flag, fan-in).
 * @param moduleMetrics - Metrics per module path.
 * @param betweennessScores - File betweenness scores.
 * @param parsedByPath - Parsed files keyed by relative path.
 * @returns The force analysis.
 */
export function computeForceAnalysis(
  graph: Graph,
  fileNodes: GraphNode[],
  fileMetrics: Map<string, FileMetrics>,
  moduleMetrics: Map<string, ModuleMetrics>,
  betweennessScores: Map<string, number>,
  parsedByPath: ReadonlyMap<string, ParsedFile>,
): ForceAnalysis {
  const moduleFiles = groupFilesByModule(fileNodes);
  const moduleCohesion = classifyModules(moduleMetrics, moduleFiles);
  const tensionFiles = findTensionFiles(graph, fileNodes);
  const bridgeFiles = findBridgeFiles(graph, fileNodes, betweennessScores);
  const extractionCandidates = findExtractionCandidates(moduleMetrics);
  const shapes = computeModuleShapes(graph, moduleMetrics, moduleFiles, parsedByPath);
  const risks = computeFileRisks(fileNodes, fileMetrics, parsedByPath, tensionFiles);
  const seamCandidates = [...shapes.seamCandidates, ...risks.seamCandidates];

  const summary = summarizeForces(
    moduleCohesion,
    tensionFiles,
    extractionCandidates,
    shapes.shallowModules.length,
    risks.localityRisks.length,
  );

  return {
    moduleCohesion,
    tensionFiles: tensionFiles.sort((a, b) => b.tension - a.tension),
    bridgeFiles: bridgeFiles.sort((a, b) => b.betweenness - a.betweenness),
    extractionCandidates: extractionCandidates.sort((a, b) => b.escapeVelocity - a.escapeVelocity),
    shallowModules: shapes.shallowModules.sort((a, b) => b.exportsPerFile - a.exportsPerFile),
    deepModules: shapes.deepModules.sort((a, b) => b.locPerExport - a.locPerExport),
    seamCandidates: seamCandidates.sort((a, b) => b.dependentModules - a.dependentModules || b.fanIn - a.fanIn),
    localityRisks: risks.localityRisks.sort((a, b) => b.blastRadius - a.blastRadius || b.tension - a.tension),
    summary,
  };
}
