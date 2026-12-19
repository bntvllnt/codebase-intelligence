import type { CodebaseGraph, FileMetrics } from "../types/index.js";
import type { OpportunityDraft } from "./opportunity-types.js";

const FRAMEWORK_ENTRYPOINT_BASENAMES: ReadonlySet<string> = new Set([
  "page.tsx",
  "page.ts",
  "layout.tsx",
  "layout.ts",
  "route.ts",
  "route.tsx",
  "template.tsx",
  "error.tsx",
  "loading.tsx",
  "not-found.tsx",
  "global-error.tsx",
  "instrumentation.ts",
]);

function isFrameworkEntrypoint(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return FRAMEWORK_ENTRYPOINT_BASENAMES.has(normalized.slice(normalized.lastIndexOf("/") + 1));
}

function addTestsOpportunity(filePath: string, metrics: FileMetrics): OpportunityDraft | undefined {
  if (metrics.hasTests) return undefined;
  if (!(metrics.cyclomaticComplexity >= 8 || metrics.blastRadius >= 5 || metrics.fanIn >= 3)) return undefined;
  return {
    kind: "add-tests",
    target: filePath,
    title: "Add regression coverage before refactoring",
    score: metrics.cyclomaticComplexity * 2 + metrics.blastRadius + metrics.fanIn * 2 + metrics.churn,
    confidence: "high",
    why: "Important file has no matching test file.",
    evidence: [
      `complexity=${metrics.cyclomaticComplexity.toFixed(1)}`,
      `blastRadius=${metrics.blastRadius}`,
      `fanIn=${metrics.fanIn}`,
      "hasTests=false",
    ],
    suggestedCommands: [
      `codebase-intelligence file . ${filePath}`,
      `codebase-intelligence dependents . ${filePath}`,
    ],
  };
}

function splitFileOpportunity(filePath: string, metrics: FileMetrics, loc: number): OpportunityDraft | undefined {
  if (!(metrics.cyclomaticComplexity >= 12 || loc >= 300)) return undefined;
  return {
    kind: "split-file",
    target: filePath,
    title: "Split complex file into smaller units",
    score: metrics.cyclomaticComplexity * 3 + loc / 40 + metrics.tension * 20,
    confidence: metrics.hasTests ? "high" : "medium",
    why: "High complexity or large file size makes future changes risky.",
    evidence: [
      `complexity=${metrics.cyclomaticComplexity.toFixed(1)}`,
      `loc=${loc}`,
      `tension=${metrics.tension.toFixed(2)}`,
    ],
    suggestedCommands: [
      `codebase-intelligence file . ${filePath}`,
      "codebase-intelligence hotspots . --metric complexity --limit 10",
    ],
  };
}

function stabilizeHotspotOpportunity(filePath: string, metrics: FileMetrics): OpportunityDraft | undefined {
  if (!(metrics.blastRadius >= 15 || metrics.fanIn >= 10 || metrics.isBridge)) return undefined;
  return {
    kind: "stabilize-hotspot",
    target: filePath,
    title: "Stabilize high-blast-radius file",
    score: metrics.blastRadius * 2 + metrics.fanIn * 2 + metrics.betweenness * 10 + (metrics.isBridge ? 15 : 0),
    confidence: metrics.hasTests ? "high" : "medium",
    why: "Many files depend on this file, so small changes can ripple broadly.",
    evidence: [
      `blastRadius=${metrics.blastRadius}`,
      `fanIn=${metrics.fanIn}`,
      `isBridge=${metrics.isBridge}`,
    ],
    suggestedCommands: [
      `codebase-intelligence dependents . ${filePath} --depth 3`,
      `codebase-intelligence file . ${filePath}`,
    ],
  };
}

function reduceApiSurfaceWhy(packageEntrypoint: boolean, frameworkEntrypoint: boolean): string {
  if (packageEntrypoint) {
    return "Exports look unused internally, but package consumers may rely on this public entrypoint.";
  }
  if (frameworkEntrypoint) {
    return "Exports look unused by imports, but framework entrypoints may be consumed by convention.";
  }
  return "Unused exports increase API surface and rename/refactor cost.";
}

function reduceApiSurfaceOpportunity(filePath: string, metrics: FileMetrics): OpportunityDraft | undefined {
  if (metrics.deadExports.length === 0) return undefined;
  const frameworkEntrypoint = isFrameworkEntrypoint(filePath);
  const packageEntrypoint = metrics.isPackageEntrypoint;
  const conventionEntrypoint = frameworkEntrypoint || packageEntrypoint;
  return {
    kind: "reduce-api-surface",
    target: filePath,
    title: conventionEntrypoint ? "Audit public API surface" : "Review unused exports",
    score: conventionEntrypoint
      ? Math.min(metrics.deadExports.length, 30) + Math.min(metrics.fanIn, 10)
      : metrics.deadExports.length * 6 + metrics.fanIn,
    confidence: conventionEntrypoint ? "low" : "medium",
    why: reduceApiSurfaceWhy(packageEntrypoint, frameworkEntrypoint),
    evidence: [
      `deadExports=${metrics.deadExports.length}`,
      `sample=${metrics.deadExports.slice(0, 5).join(", ")}`,
      `frameworkEntrypoint=${frameworkEntrypoint}`,
      `packageEntrypoint=${packageEntrypoint}`,
      metrics.packageEntrypointReason ? `packageEntrypointReason=${metrics.packageEntrypointReason}` : "",
    ].filter(Boolean),
    suggestedCommands: [
      `codebase-intelligence file . ${filePath}`,
      packageEntrypoint ? "Review package.json exports/main/types/bin before removing symbols" : "codebase-intelligence dead-exports . --limit 20",
    ],
  };
}

/**
 * Detect the per-file opportunities (tests, split, stabilize, API surface) in ranking-insertion order.
 *
 * @param filePath - Graph-relative file path.
 * @param metrics - Metrics for that file.
 * @param loc - Lines of code of that file.
 * @returns Drafts for every opportunity kind the file qualifies for.
 */
export function detectFileOpportunities(filePath: string, metrics: FileMetrics, loc: number): OpportunityDraft[] {
  return [
    addTestsOpportunity(filePath, metrics),
    splitFileOpportunity(filePath, metrics, loc),
    stabilizeHotspotOpportunity(filePath, metrics),
    reduceApiSurfaceOpportunity(filePath, metrics),
  ].filter((draft): draft is OpportunityDraft => draft !== undefined);
}

function seamOpportunities(graph: CodebaseGraph): OpportunityDraft[] {
  return graph.forceAnalysis.seamCandidates.map((seam): OpportunityDraft => ({
    kind: "extract-seam",
    target: seam.target,
    title: seam.scope === "module" ? "Extract module boundary seam" : "Extract file boundary seam",
    score: seam.fanIn + seam.dependentModules * 5 + seam.exposedSymbols,
    confidence: seam.dependentModules > 1 ? "high" : "medium",
    why: "This target exposes symbols used across module boundaries.",
    evidence: [
      seam.evidence,
      `scope=${seam.scope}`,
      `fanIn=${seam.fanIn}`,
      `dependentModules=${seam.dependentModules}`,
    ],
    suggestedCommands: [
      "codebase-intelligence forces .",
      seam.scope === "file"
        ? `codebase-intelligence dependents . ${seam.target}`
        : "codebase-intelligence modules .",
    ],
  }));
}

function localityOpportunities(graph: CodebaseGraph): OpportunityDraft[] {
  return graph.forceAnalysis.localityRisks.map((risk): OpportunityDraft => ({
    kind: "move-file",
    target: risk.file,
    title: "Review file placement and ownership",
    score: risk.blastRadius * 2 + risk.tension * 25 + risk.pulledByModuleCount * 5 + (risk.isBridge ? 10 : 0),
    confidence: risk.tension > 0.3 ? "high" : "medium",
    why: "Dependency pulls suggest this file may sit in the wrong module or own too many concepts.",
    evidence: [
      risk.evidence,
      `kind=${risk.kind}`,
      `blastRadius=${risk.blastRadius}`,
      `tension=${risk.tension.toFixed(2)}`,
    ],
    suggestedCommands: [
      `codebase-intelligence file . ${risk.file}`,
      "codebase-intelligence forces .",
    ],
  }));
}

function splitModuleOpportunities(graph: CodebaseGraph): OpportunityDraft[] {
  return graph.forceAnalysis.moduleCohesion
    .filter((module) => module.verdict === "JUNK_DRAWER" && module.files >= 3)
    .map((module): OpportunityDraft => ({
      kind: "split-module",
      target: module.path,
      title: "Split low-cohesion module",
      score: module.files + module.externalDeps + (1 - module.cohesion) * 40,
      confidence: "medium",
      why: "Module files do not form a cohesive dependency group.",
      evidence: [
        `files=${module.files}`,
        `cohesion=${module.cohesion.toFixed(2)}`,
        `externalDeps=${module.externalDeps}`,
      ],
      suggestedCommands: [
        "codebase-intelligence modules .",
        "codebase-intelligence forces .",
      ],
    }));
}

function extractionOpportunities(graph: CodebaseGraph): OpportunityDraft[] {
  return graph.forceAnalysis.extractionCandidates.map((candidate): OpportunityDraft => ({
    kind: "extract-seam",
    target: candidate.target,
    title: "Extract high-escape-velocity module",
    score: candidate.escapeVelocity * 50 + candidate.dependedByModules * 5,
    confidence: candidate.escapeVelocity >= 0.7 ? "high" : "medium",
    why: candidate.recommendation,
    evidence: [
      `escapeVelocity=${candidate.escapeVelocity.toFixed(2)}`,
      `internalDeps=${candidate.internalDeps}`,
      `externalDeps=${candidate.externalDeps}`,
      `dependedByModules=${candidate.dependedByModules}`,
    ],
    suggestedCommands: [
      "codebase-intelligence forces .",
      "codebase-intelligence modules .",
    ],
  }));
}

/**
 * Detect the force-analysis opportunities (seams, placement, module splits, extractions) in insertion order.
 *
 * @param graph - Analyzed codebase graph.
 * @returns Drafts derived from seam candidates, locality risks, junk-drawer modules, and extraction candidates.
 */
export function detectGraphOpportunities(graph: CodebaseGraph): OpportunityDraft[] {
  return [
    ...seamOpportunities(graph),
    ...localityOpportunities(graph),
    ...splitModuleOpportunities(graph),
    ...extractionOpportunities(graph),
  ];
}
