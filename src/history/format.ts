import type {
  FindingHistoryResult,
  HistoryComparison,
  HistoryIdentityBucket,
  HistoryMetricComparison,
  HistoryMovedBucket,
  HistoryVerdictChange,
} from "../types/index.js";

function metricNote(metric: HistoryMetricComparison): string {
  if (metric.status === "comparable") return "comparable";
  return `${metric.status}: ${metric.reasons.join("; ")}`;
}

function verdictText(name: string, verdict: HistoryVerdictChange): string {
  if (verdict.changed === null) return `${name} unknown`;
  const arrow = verdict.changed ? `${verdict.previous ?? "?"} -> ${verdict.current ?? "?"}` : `${verdict.current ?? "?"} (unchanged)`;
  return verdict.status === "comparable" ? `${name} ${arrow}` : `${name} ${arrow} [${verdict.status}]`;
}

function listLines(sign: string, bucket: HistoryIdentityBucket): string[] {
  const lines = bucket.items.map((item) => `  ${sign} ${item.ruleId} ${item.file}${item.count > 1 ? ` x${String(item.count)}` : ""}`);
  if (bucket.truncated) lines.push(`  ... ${String(bucket.total)} in total, list capped`);
  return lines;
}

function movedLines(bucket: HistoryMovedBucket): string[] {
  const lines = bucket.items.map((item) => `  > ${item.ruleId} ${item.from} -> ${item.to}${item.count > 1 ? ` x${String(item.count)}` : ""}`);
  if (bucket.truncated) lines.push(`  ... ${String(bucket.total)} in total, list capped`);
  return lines;
}

function comparisonLines(comparison: HistoryComparison): string[] {
  const { metrics, verdicts, health, findings, observations } = comparison;
  const lines = [
    `compare: ${comparison.previous.timestamp} -> ${comparison.latest.timestamp}`,
    `scope: ${comparison.previous.scope ?? "unknown"} -> ${comparison.latest.scope ?? "unknown"}`,
    `verdicts: ${verdictText("overall", verdicts.overall)}; ${verdictText("health", verdicts.health)}; ${verdictText("check", verdicts.check)}`,
  ];
  if (health.previous === null || health.current === null) lines.push(`health: unknown (${metricNote(metrics.health)})`);
  else if (health.delta === null) lines.push(`health: ${String(health.previous)} -> ${String(health.current)}, no delta (${metricNote(metrics.health)})`);
  else lines.push(`health: ${String(health.previous)} -> ${String(health.current)} (delta ${String(health.delta)})`);
  if (findings === null) {
    lines.push(`findings: unknown (${metricNote(metrics.findings)})`);
  } else {
    const reading = findings.status === "comparable" ? "" : " (observations of two different runs, not a trend)";
    lines.push(
      `findings [${metricNote(metrics.findings)}]${reading}: ${String(findings.added.total)} added, ${String(findings.persisting.total)} persisting, ${String(findings.noLongerSeen.total)} noLongerSeen, ${String(findings.outOfScope.total)} outOfScope, ${String(findings.newlyInScope.total)} newlyInScope, ${String(findings.moved.total)} moved`,
      ...listLines("+", findings.added),
      ...listLines("-", findings.noLongerSeen),
      ...listLines("~", findings.outOfScope),
      ...listLines("?", findings.newlyInScope),
      ...movedLines(findings.moved),
    );
  }
  if (metrics.gates.status !== "comparable") lines.push(`gates: ${metricNote(metrics.gates)}`);
  lines.push(
    `observations: ${String(observations.newlySeenFingerprints.total)} newlySeenFingerprints, ${String(observations.noLongerSeenFingerprints.total)} noLongerSeenFingerprints (fingerprints include line numbers; not resolutions)`,
  );
  return lines;
}

/** Short, agent-friendly text. The first three lines keep their original `summary`/`path`/`delta` form. */
export function formatFindingHistoryText(result: FindingHistoryResult): string {
  const delta = result.trend.delta === undefined ? "n/a" : String(result.trend.delta);
  const lines = [result.summary, `path=${result.path}`, `delta=${delta}`];
  for (const warning of result.warnings) lines.push(`warning: ${warning}`);
  if (result.comparison) lines.push(...comparisonLines(result.comparison));
  else if (result.entries.length === 1) lines.push("compare: first recorded run, nothing to compare yet");
  return lines.join("\n");
}
