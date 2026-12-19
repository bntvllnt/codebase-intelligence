import type { CheckResult, Finding } from "../types/index.js";
import { ALL_RULES } from "./registry.js";

const RULE_DESCRIPTIONS = new Map(ALL_RULES.map((r) => [r.id, r.meta.description]));
RULE_DESCRIPTIONS.set("no-stale-suppressions", "Report suppressions that no longer hide any finding.");

function platformLevel(severity: Finding["severity"]): "error" | "warning" {
  return severity === "error" ? "error" : "warning";
}

function sarifProperties(finding: Finding): Record<string, unknown> | undefined {
  const properties: Record<string, unknown> = {};
  if (finding.kind) properties.kind = finding.kind;
  if (finding.confidence) properties.confidence = finding.confidence;
  if (finding.evidence) properties.evidence = finding.evidence;
  return Object.keys(properties).length > 0 ? properties : undefined;
}

function sarifResult(finding: Finding): Record<string, unknown> {
  const properties = sarifProperties(finding);
  return {
    ruleId: finding.ruleId,
    level: platformLevel(finding.severity),
    message: { text: finding.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: finding.file },
          region: {
            startLine: finding.line,
            startColumn: finding.column,
            ...(finding.endLine !== undefined ? { endLine: finding.endLine } : {}),
            ...(finding.endColumn !== undefined ? { endColumn: finding.endColumn } : {}),
          },
        },
      },
    ],
    partialFingerprints: { ciFingerprint: finding.fingerprint },
    ...(properties ? { properties } : {}),
  };
}

/** SARIF 2.1.0 log. The fingerprint is position-derived, hence `partialFingerprints`. */
export function formatSarif(result: CheckResult): string {
  const ruleIds = [...new Set(result.findings.map((f) => f.ruleId))];
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "codebase-intelligence",
            rules: ruleIds.map((id) => ({
              id,
              shortDescription: { text: RULE_DESCRIPTIONS.get(id) ?? id },
            })),
          },
        },
        results: result.findings.map(sarifResult),
      },
    ],
  };
  return JSON.stringify(sarif, null, 2);
}

function escapeAnnotation(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A").replaceAll(":", "%3A").replaceAll(",", "%2C");
}

/** GitHub Actions workflow commands, one `::error`/`::warning` line per finding. */
export function formatAnnotations(result: CheckResult): string {
  return result.findings
    .map((finding) => {
      const level = platformLevel(finding.severity);
      const message = escapeAnnotation(`${finding.message} (${finding.ruleId})`);
      return `::${level} file=${escapeAnnotation(finding.file)},line=${String(finding.line)},col=${String(finding.column)}::${message}`;
    })
    .join("\n");
}

/** shields.io endpoint JSON for the gate verdict. */
export function formatBadge(result: CheckResult): string {
  const color = result.verdict === "pass" ? "brightgreen" : result.verdict === "warn" ? "yellow" : "red";
  return JSON.stringify(
    {
      schemaVersion: 1,
      label: "codebase",
      message: result.verdict,
      color,
    },
    null,
    2,
  );
}

/** Code Climate / GitLab code-quality report. */
export function formatCodeClimate(result: CheckResult): string {
  const issues = result.findings.map((finding) => ({
    type: "issue",
    check_name: finding.ruleId,
    description: finding.message,
    categories: ["Complexity"],
    fingerprint: finding.fingerprint,
    severity: finding.severity === "error" ? "major" : "minor",
    location: {
      path: finding.file,
      lines: { begin: finding.line, end: finding.endLine ?? finding.line },
    },
    remediation_points: finding.severity === "error" ? 50000 : 10000,
  }));
  return JSON.stringify(issues, null, 2);
}
