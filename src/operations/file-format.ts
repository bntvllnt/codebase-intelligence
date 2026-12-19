import type { DependentsError, DependentsResult } from "../core/dependents.js";
import type { FileContextError, FileContextResult } from "../core/file-context.js";
import type { OverviewResult } from "../core/overview.js";
import type { SearchResult } from "../core/search.js";
import { signatureSuffix, text } from "./format-text.js";

/**
 * Format an overview operation result for human CLI output.
 */
export function formatOverviewText(result: OverviewResult): string {
  const lines = [
    "Codebase Overview",
    "─────────────────",
    `Files:        ${result.totalFiles}`,
    `Functions:    ${result.totalFunctions}`,
    `Dependencies: ${result.totalDependencies}`,
    `Analysis:     ${result.analysis.mode} (${result.analysis.callGraphPrecision} call graph)`,
    `Avg LOC:      ${result.metrics.avgLOC}`,
    `Max Depth:    ${result.metrics.maxDepth}`,
    `Circular:     ${result.metrics.circularDeps}`,
    "",
    "Modules",
    `${"Path".padEnd(40)} ${"Files".padStart(6)} ${"LOC".padStart(8)} ${"Coupling".padStart(10)} ${"Cohesion".padStart(10)}`,
    `${"─".repeat(40)} ${"─".repeat(6)} ${"─".repeat(8)} ${"─".repeat(10)} ${"─".repeat(10)}`,
    ...result.modules.map(
      (m) =>
        `${m.path.padEnd(40)} ${String(m.files).padStart(6)} ${String(m.loc).padStart(8)} ${m.avgCoupling.padStart(10)} ${m.cohesion.toFixed(2).padStart(10)}`,
    ),
    "",
    "Top Depended Files",
    ...result.topDependedFiles.map((file) => `  ${file}`),
  ];
  return text(lines);
}

/**
 * Format a file-context operation result for human CLI output.
 */
export function formatFileContextText(result: FileContextResult | FileContextError): string {
  if ("error" in result) return result.error;

  const lines = [
    `File: ${result.path}`,
    "─".repeat(6 + result.path.length),
    `LOC: ${result.loc}`,
    "",
  ];

  if (result.exports.length > 0) {
    lines.push(
      `Exports (${result.exports.length})`,
      ...result.exports.map(
        (fileExport) =>
          `  ${fileExport.type.padEnd(12)} ${fileExport.name} (${fileExport.loc} LOC)${signatureSuffix(fileExport.typeFacts?.signature)}`,
      ),
      "",
    );
  }

  if (result.imports.length > 0) {
    lines.push(
      `Imports (${result.imports.length})`,
      ...result.imports.map((fileImport) => {
        const typeTag = fileImport.isTypeOnly ? " [type]" : "";
        return `  ${fileImport.from} → {${fileImport.symbols.join(", ")}}${typeTag}`;
      }),
      "",
    );
  }

  if (result.dependents.length > 0) {
    lines.push(
      `Dependents (${result.dependents.length})`,
      ...result.dependents.map((dependent) => {
        const typeTag = dependent.isTypeOnly ? " [type]" : "";
        return `  ${dependent.path} → {${dependent.symbols.join(", ")}}${typeTag}`;
      }),
      "",
    );
  }

  lines.push(
    "Metrics",
    `  PageRank:    ${result.metrics.pageRank}`,
    `  Betweenness: ${result.metrics.betweenness}`,
    `  Fan-in:      ${result.metrics.fanIn}`,
    `  Fan-out:     ${result.metrics.fanOut}`,
    `  Coupling:    ${result.metrics.coupling}`,
    `  Tension:     ${result.metrics.tension}`,
    `  Bridge:      ${result.metrics.isBridge ? "yes" : "no"}`,
    `  Churn:       ${result.metrics.churn}`,
    `  Complexity:  ${result.metrics.cyclomaticComplexity}`,
    `  Blast radius: ${result.metrics.blastRadius}`,
    `  Has tests:   ${result.metrics.hasTests ? `yes (${result.metrics.testFile})` : "no"}`,
  );

  if (result.metrics.deadExports.length > 0) {
    lines.push(`  Dead exports: ${result.metrics.deadExports.join(", ")}`);
  }

  return text(lines);
}

/**
 * Format a dependents operation result for human CLI output.
 */
export function formatDependentsText(result: DependentsResult | DependentsError): string {
  if ("error" in result) return result.error;

  const lines = [
    `Dependents: ${result.file}`,
    "─".repeat(13 + result.file.length),
    `Risk level: ${result.riskLevel}`,
    `Total affected: ${result.totalAffected}`,
    "",
  ];

  if (result.directDependents.length > 0) {
    lines.push(
      `Direct dependents (${result.directDependents.length}):`,
      ...result.directDependents.map((dependent) => `  ${dependent.path} → {${dependent.symbols.join(", ")}}`),
      "",
    );
  }

  if (result.transitiveDependents.length > 0) {
    lines.push(
      `Transitive dependents (${result.transitiveDependents.length}):`,
      ...result.transitiveDependents.map(
        (dependent) => `  ${dependent.path} (depth ${dependent.depth}, via ${dependent.throughPath.join(" → ")})`,
      ),
    );
  }

  return text(lines);
}

/**
 * Format a search operation result for human CLI output.
 */
export function formatSearchText(result: SearchResult): string {
  if (result.results.length === 0) {
    const lines = [`No results for "${result.query}"`];
    if (result.suggestions && result.suggestions.length > 0) {
      lines.push("", `Did you mean: ${result.suggestions.join(", ")}?`);
    }
    return text(lines);
  }

  const lines = [
    `Search: "${result.query}" (${result.results.length} results)`,
    "─".repeat(40),
  ];
  for (const searchResult of result.results) {
    lines.push(`${searchResult.file} (score: ${searchResult.score.toFixed(2)})`);
    lines.push(
      ...searchResult.symbols.map(
        (symbol) => `  ${symbol.type.padEnd(12)} ${symbol.name} (${symbol.loc} LOC, relevance: ${symbol.relevance.toFixed(2)})`,
      ),
    );
  }
  return text(lines);
}
