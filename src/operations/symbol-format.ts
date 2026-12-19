import type { ProcessesResult, SymbolContextError, SymbolContextResult } from "../core/call-graph.js";
import type { ImpactResult, RenameResult } from "../impact/index.js";
import { text } from "./format-text.js";

/**
 * Format a symbol-context operation result for human CLI output.
 */
export function formatSymbolContextText(result: SymbolContextResult | SymbolContextError): string {
  if ("error" in result) return result.error;

  const lines = [
    `Symbol: ${result.name}`,
    "─".repeat(8 + result.name.length),
    `File:       ${result.file}`,
    `Type:       ${result.type}`,
    `LOC:        ${result.loc}`,
    `Default:    ${result.isDefault ? "yes" : "no"}`,
    `Complexity: ${result.complexity}`,
    ...(result.typeFacts ? [
      `Signature:  ${result.typeFacts.signature}`,
      `Consumes:   ${result.typeFacts.consumes.length > 0 ? result.typeFacts.consumes.join(", ") : "none"}`,
      `Produces:   ${result.typeFacts.produces.length > 0 ? result.typeFacts.produces.join(", ") : "none"}`,
    ] : []),
    `Fan-in:     ${result.fanIn}`,
    `Fan-out:    ${result.fanOut}`,
    `PageRank:   ${result.pageRank}`,
    `Betweenness:${result.betweenness}`,
  ];

  if (result.callers.length > 0) {
    lines.push(
      "",
      `Callers (${result.callers.length}):`,
      ...result.callers.map((caller) => `  ${caller.symbol} (${caller.file}) [${caller.confidence}]`),
    );
  }

  if (result.callees.length > 0) {
    lines.push(
      "",
      `Callees (${result.callees.length}):`,
      ...result.callees.map((callee) => `  ${callee.symbol} (${callee.file}) [${callee.confidence}]`),
    );
  }

  return text(lines);
}

/**
 * Format an impact operation result for human CLI output.
 */
export function formatImpactText(result: ImpactResult): string {
  const lines = [
    `Impact Analysis: ${result.symbol}`,
    "─".repeat(18 + result.symbol.length),
    `Total affected: ${result.totalAffected}`,
  ];

  if (result.levels.length > 0) {
    lines.push("");
    for (const level of result.levels) {
      lines.push(`Depth ${level.depth} — ${level.risk} (${level.affected.length}):`);
      lines.push(...level.affected.map((affected) => `  ${affected.symbol} (${affected.file}) [${affected.confidence}]`));
    }
  }

  return text(lines);
}

/**
 * Format a rename operation result for human CLI output.
 */
export function formatRenameText(result: RenameResult): string {
  const lines = [
    `Rename: ${result.oldName} → ${result.newName}${result.dryRun ? " (dry run)" : ""}`,
    "─".repeat(40),
  ];

  if (result.references.length === 0) {
    lines.push(`No references found for "${result.oldName}"`);
    return text(lines);
  }

  lines.push(
    `References (${result.references.length}):`,
    ...result.references.map((reference) => `  ${reference.file} [${reference.confidence}] ${reference.symbol}`),
  );
  return text(lines);
}

/**
 * Format a processes operation result for human CLI output.
 */
export function formatProcessesText(result: ProcessesResult): string {
  const lines = [
    `Processes (${result.processes.length} of ${result.totalProcesses})`,
    "─".repeat(30),
  ];

  if (result.processes.length === 0) {
    lines.push("No processes found.");
    return text(lines);
  }

  for (const process of result.processes) {
    lines.push(
      "",
      `${process.name} (depth: ${process.depth}, modules: ${process.modulesTouched.join(", ")})`,
      `  Entry: ${process.entryPoint.file}::${process.entryPoint.symbol}`,
      ...process.steps.map((step) => `  ${String(step.step).padStart(3)}. ${step.file}::${step.symbol}`),
    );
  }

  return text(lines);
}
