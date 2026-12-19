import type { ChangesError, ChangesResult } from "../core/changes.js";
import type { CodebaseMapOptions, CodebaseMapResult } from "../map/index.js";
import { text } from "./format-text.js";

function quoteDot(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Format a changes operation result for human CLI output.
 */
export function formatChangesText(result: ChangesResult | ChangesError): string {
  if ("error" in result) return result.error;

  const lines = [
    `Changes (${result.scope})`,
    "─".repeat(20),
  ];

  if (result.changedFiles.length === 0) {
    lines.push("No changes detected.");
    return text(lines);
  }

  lines.push(
    `Changed files (${result.changedFiles.length}):`,
    ...result.changedFiles.map((file) => `  ${file}`),
  );

  if (result.changedSymbols.length > 0) {
    lines.push(
      "",
      "Changed symbols:",
      ...result.changedSymbols.map((changedSymbol) => `  ${changedSymbol.file}: ${changedSymbol.symbols.join(", ")}`),
    );
  }

  if (result.affectedFiles.length > 0) {
    lines.push(
      "",
      `Affected files (${result.affectedFiles.length}):`,
      ...result.affectedFiles.map((file) => `  ${file}`),
    );
  }

  if (result.fileRiskMetrics.length > 0) {
    lines.push(
      "",
      "Risk Metrics",
      `${"File".padEnd(50)} ${"Blast".padStart(8)} ${"Cmplx".padStart(8)} ${"Churn".padStart(8)}`,
      `${"─".repeat(50)} ${"─".repeat(8)} ${"─".repeat(8)} ${"─".repeat(8)}`,
      ...result.fileRiskMetrics.map(
        (metric) =>
          `${metric.file.padEnd(50)} ${String(metric.blastRadius).padStart(8)} ${metric.complexity.toFixed(1).padStart(8)} ${String(metric.churn).padStart(8)}`,
      ),
    );
  }

  return text(lines);
}

function formatCodebaseMapDot(result: CodebaseMapResult): string {
  const lines = [
    "digraph CodebaseMap {",
    "  rankdir=LR;",
    "  node [shape=box];",
    ...result.nodes.map((node) =>
      `  ${quoteDot(node.id)} [label=${quoteDot(`${node.kind}: ${node.label}`)}];`
    ),
    ...result.edges.map((edge) =>
      `  ${quoteDot(edge.from)} -> ${quoteDot(edge.to)} [label=${quoteDot(edge.kind)}];`
    ),
    "}",
  ];
  return text(lines);
}

function formatCodebaseMapGraphml(result: CodebaseMapResult): string {
  const lines = [
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
    "<graphml xmlns=\"http://graphml.graphdrawing.org/xmlns\">",
    "  <graph id=\"codebase-map\" edgedefault=\"directed\">",
    ...result.nodes.map((node) =>
      `    <node id="${escapeXml(node.id)}"><data key="kind">${escapeXml(node.kind)}</data><data key="label">${escapeXml(node.label)}</data></node>`
    ),
    ...result.edges.map((edge) =>
      `    <edge id="${escapeXml(edge.id)}" source="${escapeXml(edge.from)}" target="${escapeXml(edge.to)}"><data key="kind">${escapeXml(edge.kind)}</data><data key="label">${escapeXml(edge.label)}</data></edge>`
    ),
    "  </graph>",
    "</graphml>",
  ];
  return text(lines);
}

/**
 * Format a codebase map operation result for human CLI or graph export output.
 */
export function formatCodebaseMapText(result: CodebaseMapResult, input: CodebaseMapOptions = {}): string {
  if (input.format === "dot") return formatCodebaseMapDot(result);
  if (input.format === "graphml") return formatCodebaseMapGraphml(result);

  const lines = [
    "Codebase Map",
    "────────────",
    result.summary,
    `Focus: ${result.overview.focus ?? "overview"}`,
    result.overview.scope ? `Scope: ${result.overview.scope}` : "",
    `Depth: ${result.overview.depth}`,
    `Nodes: ${result.overview.totalNodes}`,
    `Edges: ${result.overview.totalEdges}`,
    `Evidence: ${result.overview.totalEvidence}`,
    `Context: ${result.contextPack.tokenEstimate}/${result.contextPack.tokenBudget} tokens`,
  ].filter(Boolean);

  if (result.contextPack.rankedFiles.length > 0) {
    lines.push(
      "",
      "Files",
      ...result.contextPack.rankedFiles.map((file) => `  ${file.rank}. ${file.path} — ${file.reason}`),
    );
  }

  if (result.contextPack.rankedSymbols.length > 0) {
    lines.push(
      "",
      "Symbols",
      ...result.contextPack.rankedSymbols.map((symbol) => `  ${symbol.rank}. ${symbol.file}::${symbol.symbol} — ${symbol.reason}`),
    );
  }

  if (result.contextPack.tests.length > 0) {
    lines.push(
      "",
      "Tests",
      ...result.contextPack.tests.map((test) => `  ${test.rank}. ${test.path} covers ${test.covers}`),
    );
  }

  if (result.contextPack.nextCommands.length > 0) {
    lines.push("", "Next", ...result.contextPack.nextCommands.map((command) => `  ${command}`));
  }

  return text(lines);
}
