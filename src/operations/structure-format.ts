import type { ClustersResult, GroupsResult, ModuleStructureResult } from "../core/structure.js";
import type { ForcesResult } from "../core/forces.js";
import type { HighwaysResult } from "../highways/index.js";
import type { BoundariesResult } from "../types/index.js";
import { text } from "./format-text.js";

/**
 * Format a module-structure operation result for human CLI output.
 */
export function formatModuleStructureText(result: ModuleStructureResult): string {
  const lines = [
    "Module Structure",
    "────────────────",
    `${"Path".padEnd(30)} ${"Files".padStart(6)} ${"LOC".padStart(8)} ${"Cohesion".padStart(10)} ${"EscVel".padStart(8)}`,
    `${"─".repeat(30)} ${"─".repeat(6)} ${"─".repeat(8)} ${"─".repeat(10)} ${"─".repeat(8)}`,
    ...result.modules.map(
      (module) =>
        `${module.path.padEnd(30)} ${String(module.files).padStart(6)} ${String(module.loc).padStart(8)} ${module.cohesion.toFixed(2).padStart(10)} ${module.escapeVelocity.toFixed(2).padStart(8)}`,
    ),
  ];

  if (result.crossModuleDeps.length > 0) {
    lines.push(
      "",
      `Cross-Module Dependencies (${result.crossModuleDeps.length}):`,
      ...result.crossModuleDeps.slice(0, 20).map((dependency) => `  ${dependency.from} → ${dependency.to} (weight: ${dependency.weight})`),
    );
  }

  if (result.circularDeps.length > 0) {
    lines.push(
      "",
      `Circular Dependencies (${result.circularDeps.length}):`,
      ...result.circularDeps.map((cycle) => `  [${cycle.severity}] ${cycle.cycle.map((path) => path.join(" → ")).join("; ")}`),
    );
  }

  return text(lines);
}

/**
 * Format a groups operation result for human CLI output.
 */
export function formatGroupsText(result: GroupsResult): string {
  return text([
    "Groups",
    "──────",
    `${"#".padStart(3)} ${"Name".padEnd(20)} ${"Files".padStart(6)} ${"LOC".padStart(8)} ${"Importance".padStart(12)} ${"Coupling".padStart(10)}`,
    `${"─".repeat(3)} ${"─".repeat(20)} ${"─".repeat(6)} ${"─".repeat(8)} ${"─".repeat(12)} ${"─".repeat(10)}`,
    ...result.groups.map(
      (group) =>
        `${String(group.rank).padStart(3)} ${group.name.padEnd(20)} ${String(group.files).padStart(6)} ${String(group.loc).padStart(8)} ${group.importance.padStart(12)} ${String(group.coupling.total).padStart(10)}`,
    ),
  ]);
}

/**
 * Format a clusters operation result for human CLI output.
 */
export function formatClustersText(result: ClustersResult): string {
  const lines = [
    `Clusters (${result.clusters.length} of ${result.totalClusters})`,
    "─".repeat(30),
  ];

  for (const cluster of result.clusters) {
    lines.push(
      "",
      `${cluster.name} (${cluster.fileCount} files, cohesion: ${cluster.cohesion.toFixed(2)})`,
      ...cluster.files.map((file) => `  ${file}`),
    );
  }

  return text(lines);
}

/**
 * Format a forces operation result for human CLI output.
 */
export function formatForcesText(result: ForcesResult): string {
  const lines = [
    "Force Analysis",
    "──────────────",
    result.summary,
    "",
    "Module Cohesion:",
    ...result.moduleCohesion.map((module) => `  ${module.path.padEnd(30)} ${module.verdict.padEnd(14)} cohesion: ${module.cohesion.toFixed(2)}`),
  ];

  if (result.tensionFiles.length > 0) {
    lines.push("", `Tension Files (${result.tensionFiles.length}):`);
    for (const tensionFile of result.tensionFiles) {
      lines.push(`  ${tensionFile.file} (tension: ${tensionFile.tension.toFixed(2)})`);
      lines.push(
        ...tensionFile.pulledBy.map(
          (pull) => `    ← ${pull.module} (strength: ${pull.strength.toFixed(2)}, symbols: ${pull.symbols.join(", ")})`,
        ),
      );
    }
  }

  if (result.bridgeFiles.length > 0) {
    lines.push(
      "",
      `Bridge Files (${result.bridgeFiles.length}):`,
      ...result.bridgeFiles.map((bridge) => `  ${bridge.file} (betweenness: ${bridge.betweenness.toFixed(3)}, role: ${bridge.role})`),
    );
  }

  if (result.extractionCandidates.length > 0) {
    lines.push("", `Extraction Candidates (${result.extractionCandidates.length}):`);
    for (const extraction of result.extractionCandidates) {
      lines.push(`  ${extraction.target} (escape velocity: ${extraction.escapeVelocity.toFixed(2)})`);
      lines.push(`    ${extraction.recommendation}`);
    }
  }

  if (result.shallowModules.length > 0) {
    lines.push("", `Shallow Modules (${result.shallowModules.length}):`);
    for (const module of result.shallowModules) {
      lines.push(`  ${module.module} (${module.exports} exports, cohesion: ${module.cohesion.toFixed(2)})`);
      lines.push(`    ${module.evidence}`);
    }
  }

  if (result.deepModules.length > 0) {
    lines.push("", `Deep Modules (${result.deepModules.length}):`);
    for (const module of result.deepModules) {
      lines.push(`  ${module.module} (${module.exports} exports, depended by: ${module.dependedByModules})`);
      lines.push(`    ${module.evidence}`);
    }
  }

  if (result.seamCandidates.length > 0) {
    lines.push("", `Seam Candidates (${result.seamCandidates.length}):`);
    for (const seam of result.seamCandidates) {
      lines.push(`  ${seam.target} [${seam.scope}] (dependents: ${seam.dependentModules}, fan-in: ${seam.fanIn})`);
      lines.push(`    ${seam.evidence}`);
    }
  }

  if (result.localityRisks.length > 0) {
    lines.push("", `Locality Risks (${result.localityRisks.length}):`);
    for (const risk of result.localityRisks) {
      lines.push(`  ${risk.file} [${risk.kind}] (blast radius: ${risk.blastRadius}, tension: ${risk.tension.toFixed(2)})`);
      lines.push(`    ${risk.evidence}`);
    }
  }

  return text(lines);
}

/**
 * Format a boundaries operation result for human CLI output.
 */
export function formatBoundariesText(result: BoundariesResult, input: { list?: boolean } = {}): string {
  const lines = [
    `Boundaries: ${result.verdict.toUpperCase()}`,
    "────────────────",
    `Preset: ${result.preset}`,
    `Zones: ${result.summary.zones}`,
    `Rules: ${result.summary.rules}`,
    `Checked edges: ${result.summary.checkedEdges}`,
    `Violations: ${result.summary.violations}`,
    `Unassigned files: ${result.summary.unassignedFiles}`,
  ];

  if (input.list) {
    lines.push("", "Zones");
    for (const zone of result.zones) {
      lines.push(`  ${zone.name}: ${zone.matchedFiles.length} file(s)`);
      lines.push(`    patterns: ${zone.patterns.join(", ")}`);
    }

    lines.push("", "Rules");
    for (const rule of result.rules) {
      const allow = rule.allow ? ` allow=${rule.allow.join(",")}` : "";
      const forbid = rule.forbid ? ` forbid=${rule.forbid.join(",")}` : "";
      lines.push(`  from=${rule.from}${allow}${forbid}`);
    }
  }

  if (result.violations.length === 0) {
    lines.push("", "No boundary violations.");
    return text(lines);
  }

  lines.push("", "Violations");
  for (const violation of result.violations.slice(0, 20)) {
    lines.push(
      `  ${violation.id} ${violation.source} -> ${violation.target}`,
      `    ${violation.message}`,
      `    rule=${violation.ruleId}; symbols=${violation.symbols.length > 0 ? violation.symbols.join(",") : "*"}`,
      `    next=${violation.actions[0]?.command ?? "Inspect manually"}`,
    );
  }

  return text(lines);
}

/**
 * Format a highways operation result for human CLI output.
 */
export function formatHighwaysText(result: HighwaysResult): string {
  const lines = [
    `Highways (${result.opportunities.length} of ${result.totalOpportunities})`,
    "─".repeat(30),
    `Routes: ${result.totalRoutes}`,
    `Sinks: ${result.totalSinks}`,
    `Min routes: ${result.minRoutes}`,
    result.operation ? `Operation: ${result.operation}` : "",
    result.shape ? `Shape: ${result.shape}` : "",
    "",
    result.summary,
  ].filter(Boolean);

  if (result.trace) {
    lines.push("", `Trace: ${result.trace.id} (${result.trace.found ? "found" : "not found"})`);
  }

  for (const opportunity of result.opportunities) {
    lines.push(
      "",
      `${opportunity.id} [${opportunity.kind}] ${opportunity.operation} → ${opportunity.sink.symbol}`,
      `  Canonical: ${opportunity.canonicalNode.file}::${opportunity.canonicalNode.symbol}`,
      `  Bypass routes: ${opportunity.bypassRoutes.map((route) => route.entryPoint.symbol).join(", ")}`,
      `  Blast radius: ${opportunity.blastRadius}`,
      `  Evidence: ${opportunity.evidence.join("; ")}`,
      `  Next: ${opportunity.contextPack.nextSafeCommand}`,
    );
    if (opportunity.duplicatedCallees && opportunity.duplicatedCallees.length > 0) {
      lines.push(`  Duplicated callees: ${opportunity.duplicatedCallees.map((step) => step.symbol).join(", ")}`);
    }
    if (opportunity.proposal) {
      lines.push(
        `  Proposal: ${opportunity.proposal.name} in ${opportunity.proposal.file}`,
        `  Signature: ${opportunity.proposal.signature}`,
        `  Cycle safety: ${opportunity.proposal.cycleSafety.safe ? "safe" : "unsafe"} — ${opportunity.proposal.cycleSafety.reason}`,
      );
    }
  }

  return text(lines);
}
