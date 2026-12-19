import type {
  CheckSummary,
  CheckSuppression,
  CodebaseIntelligenceConfig,
  Finding,
  FindingAction,
  Verdict,
} from "../types/index.js";

export function summarize(findings: Finding[], suppressions: CheckSuppression[]): CheckSummary {
  const rules: Record<string, number> = {};
  let error = 0;
  let warn = 0;
  let suppressed = 0;
  let staleSuppressions = 0;
  for (const f of findings) {
    rules[f.ruleId] = (rules[f.ruleId] ?? 0) + 1;
    if (f.severity === "error") error++;
    else warn++;
  }
  for (const suppression of suppressions) {
    if (suppression.status === "active") suppressed += suppression.suppressed;
    else staleSuppressions += 1;
  }
  return { error, warn, suppressed, staleSuppressions, rules };
}

/**
 * Gate verdict. `maxWarnings` is an independent count gate, but `failOn: "never"`
 * disables all gating.
 */
export function computeVerdict(summary: CheckSummary, config: CodebaseIntelligenceConfig): Verdict {
  const failOn = config.ci?.failOn ?? "error";
  const maxWarnings = config.ci?.maxWarnings ?? -1;
  if (summary.error + summary.warn === 0) return "pass";

  let failing = false;
  if (failOn === "error") failing = summary.error > 0;
  else if (failOn === "warn") failing = summary.error > 0 || summary.warn > 0;
  if (failOn !== "never" && maxWarnings >= 0 && summary.warn > maxWarnings) failing = true;

  return failing ? "fail" : "warn";
}

function defaultActionFor(finding: Finding): FindingAction {
  return {
    kind: "inspect-file",
    auto_fixable: false,
    command: `codebase-intelligence file . ${finding.file}`,
    reason: `${finding.ruleId} at ${finding.file}:${String(finding.line)}`,
  };
}

/** Give every finding that lacks next-step actions a default "inspect the file" action. */
export function withActions(findings: Finding[]): Finding[] {
  return findings.map((finding) => {
    if (finding.actions && finding.actions.length > 0) return finding;
    return { ...finding, actions: [defaultActionFor(finding)] };
  });
}
