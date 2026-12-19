import type { CheckResult, Finding, OutputFormat } from "../types/index.js";
import { formatAnnotations, formatBadge, formatCodeClimate, formatSarif } from "./format-ci.js";

const MARKDOWN_ROW_LIMIT = 50;
const COMPACT_ROW_LIMIT = 10;

/** Shared by text output and the CLI --summary flag. */
export function formatSummaryLine(result: CheckResult): string {
  const suppressionText = result.summary.suppressed > 0 || result.summary.staleSuppressions > 0
    ? `, ${String(result.summary.suppressed)} suppressed, ${String(result.summary.staleSuppressions)} stale suppression(s)`
    : "";
  return `${String(result.summary.error)} error(s), ${String(result.summary.warn)} warning(s)${suppressionText} — ${result.verdict.toUpperCase()}`;
}

export function formatJson(result: CheckResult): string {
  return JSON.stringify(
    {
      verdict: result.verdict,
      summary: result.summary,
      configPath: result.configPath,
      suppressions: result.suppressions,
      findings: result.findings,
    },
    null,
    2,
  );
}

function textLines(findings: Finding[]): string[] {
  if (findings.length === 0) return ["No findings."];
  const lines: string[] = [];
  let currentFile = "";
  for (const f of findings) {
    if (f.file !== currentFile) {
      currentFile = f.file;
      lines.push("", currentFile);
    }
    lines.push(`  ${String(f.line)}:${String(f.column)}  ${f.severity.padEnd(5)}  ${f.message}  (${f.ruleId})`);
  }
  lines.push("");
  return lines;
}

export function formatText(result: CheckResult): string {
  return [...textLines(result.findings), formatSummaryLine(result)].join("\n");
}

export function formatMarkdown(result: CheckResult): string {
  const lines = [
    "## Codebase Intelligence",
    "",
    `**Verdict:** ${result.verdict.toUpperCase()}`,
    `**Summary:** ${formatSummaryLine(result)}`,
    "",
  ];

  if (result.findings.length === 0) {
    lines.push("No findings.");
    return lines.join("\n");
  }

  lines.push("| Severity | Rule | Location | Finding |", "|---|---|---|---|");
  for (const finding of result.findings.slice(0, MARKDOWN_ROW_LIMIT)) {
    const message = finding.message.replaceAll("|", "\\|");
    lines.push(`| ${finding.severity} | \`${finding.ruleId}\` | \`${finding.file}:${String(finding.line)}\` | ${message} |`);
  }
  const omitted = result.findings.length - MARKDOWN_ROW_LIMIT;
  if (omitted > 0) lines.push(`| info | truncated | - | ${String(omitted)} more finding(s) omitted from markdown output. |`);
  return lines.join("\n");
}

export function formatPrComment(result: CheckResult, platform: "github" | "gitlab"): string {
  return `${formatMarkdown(result)}\n\n<!-- codebase-intelligence:pr-comment-${platform} -->`;
}

export function formatCompact(result: CheckResult): string {
  const lines = [formatSummaryLine(result)];
  for (const finding of result.findings.slice(0, COMPACT_ROW_LIMIT)) {
    lines.push(`${finding.severity.toUpperCase()} ${finding.file}:${String(finding.line)} ${finding.ruleId} — ${finding.message}`);
  }
  const omitted = result.findings.length - COMPACT_ROW_LIMIT;
  if (omitted > 0) lines.push(`… ${String(omitted)} more finding(s)`);
  return lines.join("\n");
}

export function formatResult(result: CheckResult, format: OutputFormat): string {
  switch (format) {
    case "json":
      return formatJson(result);
    case "sarif":
      return formatSarif(result);
    case "markdown":
      return formatMarkdown(result);
    case "annotations":
      return formatAnnotations(result);
    case "pr-comment-github":
      return formatPrComment(result, "github");
    case "pr-comment-gitlab":
      return formatPrComment(result, "gitlab");
    case "badge":
      return formatBadge(result);
    case "codeclimate":
      return formatCodeClimate(result);
    case "compact":
      return formatCompact(result);
    default:
      return formatText(result);
  }
}
