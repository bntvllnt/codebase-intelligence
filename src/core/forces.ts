import type { CodebaseGraph } from "../types/index.js";

export interface ForcesResult {
  moduleCohesion: Array<{ path: string; cohesion: number; verdict: string; files: number }>;
  tensionFiles: Array<{ file: string; tension: number; pulledBy: Array<{ module: string; strength: number; symbols: string[] }>; recommendation: string }>;
  bridgeFiles: Array<{ file: string; betweenness: number; connects: string[]; role: string }>;
  extractionCandidates: Array<{ target: string; escapeVelocity: number; recommendation: string }>;
  shallowModules: Array<{ module: string; files: number; exports: number; exportsPerFile: number; cohesion: number; locPerExport: number; evidence: string }>;
  deepModules: Array<{ module: string; files: number; exports: number; exportsPerFile: number; locPerExport: number; dependedByModules: number; evidence: string }>;
  seamCandidates: Array<{ target: string; scope: string; exposedSymbols: number; fanIn: number; dependentModules: number; evidence: string }>;
  localityRisks: Array<{ file: string; kind: string; tension: number; blastRadius: number; isBridge: boolean; pulledByModuleCount: number; evidence: string }>;
  summary: string;
}

export function computeForces(
  graph: CodebaseGraph,
  cohesionThreshold?: number,
  tensionThreshold?: number,
  escapeThreshold?: number,
): ForcesResult {
  const cohesionMin = cohesionThreshold ?? 0.6;
  const tensionMin = tensionThreshold ?? 0.3;
  const escapeMin = escapeThreshold ?? 0.5;

  type CohesionVerdict = "COHESIVE" | "MODERATE" | "JUNK_DRAWER" | "LEAF";
  const moduleCohesion = graph.forceAnalysis.moduleCohesion.map((m) => {
    if (m.verdict === "LEAF") return { path: m.path, cohesion: m.cohesion, verdict: "LEAF", files: m.files };
    const verdict: CohesionVerdict = m.cohesion >= cohesionMin ? "COHESIVE" : m.cohesion >= cohesionMin * 0.67 ? "MODERATE" : "JUNK_DRAWER";
    return { path: m.path, cohesion: m.cohesion, verdict, files: m.files };
  });

  const tensionFiles = graph.forceAnalysis.tensionFiles.filter((t) => t.tension > tensionMin);
  const extractionCandidates = graph.forceAnalysis.extractionCandidates
    .filter((e) => e.escapeVelocity >= escapeMin)
    .map((e) => ({ target: e.target, escapeVelocity: e.escapeVelocity, recommendation: e.recommendation }));

  return {
    moduleCohesion,
    tensionFiles,
    bridgeFiles: graph.forceAnalysis.bridgeFiles,
    extractionCandidates,
    shallowModules: graph.forceAnalysis.shallowModules,
    deepModules: graph.forceAnalysis.deepModules,
    seamCandidates: graph.forceAnalysis.seamCandidates,
    localityRisks: graph.forceAnalysis.localityRisks,
    summary: graph.forceAnalysis.summary,
  };
}
