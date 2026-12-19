import type { DeadExportsResult } from "../core/dead-exports.js";
import type { HotspotsResult } from "../core/hotspots.js";
import type { OpportunitiesResult } from "../core/opportunity-types.js";
import type { ContentDriftResult } from "../drift/index.js";
import type { DuplicationResult } from "../duplication/index.js";
import type { HealthOptions, HealthResult } from "../health/index.js";
import { text } from "./format-text.js";

/**
 * Format a hotspots operation result for human CLI output.
 */
export function formatHotspotsText(result: HotspotsResult): string {
  return text([
    `Hotspots: ${result.metric}`,
    `──────────${"─".repeat(result.metric.length)}`,
    `${"Path".padEnd(50)} ${"Score".padStart(10)} Reason`,
    `${"─".repeat(50)} ${"─".repeat(10)} ${"─".repeat(30)}`,
    ...result.hotspots.map((hotspot) => `${hotspot.path.padEnd(50)} ${hotspot.score.toFixed(2).padStart(10)} ${hotspot.reason}`),
    "",
    result.summary,
  ]);
}

/**
 * Format a dead-exports operation result for human CLI output.
 */
export function formatDeadExportsText(result: DeadExportsResult): string {
  const lines = [
    "Dead Exports",
    "────────────",
    result.summary,
  ];

  if (result.files.length > 0) {
    lines.push("");
    for (const file of result.files) {
      lines.push(`${file.path} (${file.deadExports.length}/${file.totalExports} unused, ${file.confidence} confidence):`);
      if (file.packageEntrypointReason) lines.push(`  public API: ${file.packageEntrypointReason}`);
      lines.push(...file.deadExports.map((deadExport) => `  - ${deadExport}`));
    }
  }

  return text(lines);
}

/**
 * Format an opportunities operation result for human CLI output.
 */
export function formatOpportunitiesText(result: OpportunitiesResult): string {
  const lines = [
    `Opportunities (${result.opportunities.length} of ${result.totalOpportunities})`,
    "─".repeat(40),
    result.summary,
  ];

  for (const opportunity of result.opportunities) {
    lines.push(
      "",
      `#${opportunity.rank} [${opportunity.priority}] ${opportunity.title}`,
      `  Target:     ${opportunity.target}`,
      `  Kind:       ${opportunity.kind}`,
      `  Score:      ${opportunity.score.toFixed(1)} (${opportunity.confidence} confidence)`,
      `  Why:        ${opportunity.why}`,
      `  Evidence:   ${opportunity.evidence.join("; ")}`,
      `  Next:       ${opportunity.suggestedCommands[0] ?? "Review target manually"}`,
    );
  }

  return text(lines);
}

/**
 * Format a duplication operation result for human CLI output.
 */
export function formatDuplicationText(result: DuplicationResult): string {
  const lines = [
    `Duplicate Families: ${result.mode}`,
    "─".repeat(28 + result.mode.length),
    `Threshold: ${result.threshold}`,
    `Min tokens: ${result.minTokens}`,
    `Candidates: ${result.totalCandidates}`,
    `Families: ${result.totalFamilies}`,
  ];

  if (result.skipLocal) lines.push("Local-only families: skipped");

  if (result.families.length === 0) {
    lines.push("", result.trace ? `Trace ${result.trace.id}: ${result.trace.reason ?? "not found"}` : "No duplicate families found.");
    return text(lines);
  }

  for (const family of result.families) {
    lines.push(
      "",
      `${family.id} (${family.memberCount} members, ${family.tokenCount} tokens, similarity ${family.similarity.minimum}-${family.similarity.average})`,
      `  ${family.evidence}`,
      ...family.members.map((member) => `  - ${member.file}::${member.symbol} (${member.loc} LOC)`),
    );
  }

  if (result.trace?.found) {
    lines.push("", `Trace: ${result.trace.id}`);
    for (const member of result.trace.members) {
      lines.push(`  ${member.file}::${member.symbol}`);
      lines.push(`    ${member.tokens.join(" ")}`);
      if (member.truncated) lines.push("    ...");
    }
    if (result.trace.pairwise.length > 0) {
      lines.push("  Pairwise:");
      lines.push(...result.trace.pairwise.map((pair) => `    ${pair.left} ↔ ${pair.right}: ${pair.similarity}`));
    }
  }

  return text(lines);
}

/**
 * Format a content drift operation result for human CLI output.
 */
export function formatContentDriftText(result: ContentDriftResult): string {
  const lines = [
    `Content Drift (${result.findings.length} of ${result.totalFindings})`,
    "─".repeat(34),
    `Mode: ${result.mode}`,
    `Baseline: ${result.baseline.status}`,
    `Min score: ${result.minScore}`,
    result.focus ? `Focus: ${result.focus}` : "",
    result.scope ? `Scope: ${result.scope}` : "",
    "",
    result.summary,
  ].filter(Boolean);

  for (const finding of result.findings) {
    lines.push(
      "",
      `${finding.id} [${finding.severity}] ${finding.kind} (${finding.score})`,
      `  File: ${finding.file}`,
      `  Intent: ${finding.declaredIntent.tokens.length > 0 ? finding.declaredIntent.tokens.join(", ") : "none"}`,
      `  Behavior: ${finding.actualBehavior.tokens.length > 0 ? finding.actualBehavior.tokens.join(", ") : "none"}`,
      `  Evidence: ${finding.evidenceIds.join(", ")}`,
      `  Next: ${finding.actions[0]?.command ?? "Inspect manually"}`,
    );
  }

  return text(lines);
}

/**
 * Format a health operation result for human CLI output.
 */
export function formatHealthText(result: HealthResult, input: HealthOptions = {}): string {
  if (input.score) {
    return `Health Score: ${result.score.toFixed(2)} (${result.verdict}, min ${result.minScore})`;
  }

  const lines = [
    `Health Score: ${result.score.toFixed(2)} (${result.verdict})`,
    "────────────────────────",
    `Min score: ${result.minScore}`,
    `Coverage: ${result.coverage.source} (${result.coverage.coveredFiles}/${result.coverage.totalFiles})`,
    result.coverage.warning ? `Coverage warning: ${result.coverage.warning}` : "",
    "",
    "Components",
    `  Maintainability: ${result.components.maintainability.toFixed(2)}`,
    `  Complexity:      ${result.components.complexity.toFixed(2)}`,
    `  Churn:           ${result.components.churn.toFixed(2)}`,
    `  Coupling:        ${result.components.coupling.toFixed(2)}`,
    `  Coverage:        ${result.components.coverage.toFixed(2)}`,
    `  Blast radius:    ${result.components.blastRadius.toFixed(2)}`,
    "",
    "Top Risk Files",
  ].filter(Boolean);

  for (const file of result.hotspots.slice(0, 10)) {
    lines.push(
      `  ${file.file}`,
      `    risk=${file.riskScore.toFixed(2)} maintainability=${file.maintainabilityIndex.toFixed(2)} crap=${file.crapScore.toFixed(2)} coverage=${file.coverage.toFixed(0)}%`,
      `    ${file.evidence.join(", ")}`,
    );
  }

  if (result.actions.length > 0) {
    lines.push("", "Next", ...result.actions.map((action) => `  ${action.command} # ${action.reason}`));
  }

  lines.push("", result.summary);
  return text(lines);
}
