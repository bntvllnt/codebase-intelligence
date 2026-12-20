import fs from "fs";
import path from "path";
import type { CheckObservation, CheckResult, CodebaseGraph, OutputFormat, Verdict } from "../types/index.js";
import { computeChanges } from "../core/index.js";
import { computeHealth, type HealthResult } from "../health/index.js";
import { runCheck } from "../rules/check.js";
import {
  formatAnnotations,
  formatBadge,
  formatCodeClimate,
  formatCompactFindings,
  formatFindingsTable,
  formatSarif,
  formatSummaryCounts,
  formatSummaryLine,
  formatTextFindings,
} from "../rules/format.js";
import { computeWorkspaces, type WorkspacesResult } from "../workspaces/index.js";

/** The base a `new-only` run compares against when none is given. Public, so history can record it without hashing it. */
export const DEFAULT_CI_BASE = "origin/main";

export type CiFormat = OutputFormat;
export type CiExitCode = 0 | 1;

export interface CiOptions {
  configPath?: string;
  base?: string;
  newOnly?: boolean;
  failOn?: "error" | "warn" | "never";
  minScore?: number;
  maxNew?: number;
  baseline?: string;
  format?: CiFormat;
  output?: string;
  summary?: boolean;
  production?: boolean;
  changedSince?: string;
  diffFile?: string;
  changedWorkspaces?: boolean;
  /** Receives the effective config and applied scope of the check run, for local history. */
  observe?: (observation: CheckObservation) => void;
}

export interface CiGate {
  name: string;
  verdict: Verdict;
  summary: string;
}

export interface CiResult {
  verdict: "pass" | "fail";
  exitCode: CiExitCode;
  base: string;
  newOnly: boolean;
  summary: string;
  gates: CiGate[];
  check: CheckResult;
  health: HealthResult;
  changes: ReturnType<typeof computeChanges>;
  workspaces?: WorkspacesResult;
  baseline: {
    path?: string;
    ignoredFindings: number;
  };
}

/** Fingerprints a baseline file lists; empty when no baseline is given or the file is missing. Read once per run, by `runCi`. */
function baselineFingerprints(rootDir: string, baselinePath: string | undefined): Set<string> {
  if (!baselinePath) return new Set<string>();
  const resolved = path.resolve(rootDir, baselinePath);
  if (!fs.existsSync(resolved)) return new Set<string>();
  const parsed: unknown = JSON.parse(fs.readFileSync(resolved, "utf-8"));
  if (Array.isArray(parsed)) return new Set(parsed.filter((item): item is string => typeof item === "string"));
  if (parsed && typeof parsed === "object" && "findings" in parsed) {
    const findings = (parsed as { findings?: unknown }).findings;
    if (Array.isArray(findings)) {
      return new Set(
        findings
          .map((item) => item && typeof item === "object" && "fingerprint" in item ? (item as { fingerprint?: unknown }).fingerprint : undefined)
          .filter((item): item is string => typeof item === "string"),
      );
    }
  }
  if (parsed && typeof parsed === "object" && "fingerprints" in parsed) {
    const fingerprints = (parsed as { fingerprints?: unknown }).fingerprints;
    if (Array.isArray(fingerprints)) return new Set(fingerprints.filter((item): item is string => typeof item === "string"));
  }
  return new Set<string>();
}

/**
 * The one place the overall CI verdict is decided: FAIL when any gate fails, otherwise PASS.
 * The exit code, every output format and the JSON verdict all read this value.
 */
function overallVerdict(gates: readonly CiGate[]): CiResult["verdict"] {
  return gates.some((gate) => gate.verdict === "fail") ? "fail" : "pass";
}

function ciSummary(verdict: CiResult["verdict"], gates: readonly CiGate[], check: CheckResult, health: HealthResult, workspaces: WorkspacesResult | undefined): string {
  const gateList = gates.map((gate) => `${gate.name} ${gate.verdict.toUpperCase()}`).join(", ");
  return `CI ${verdict.toUpperCase()} [${gateList}]: ${formatSummaryCounts(check)}; health ${health.score.toFixed(2)}/${String(health.minScore)}.${workspaces ? ` ${workspaces.summary}` : ""}`;
}

/**
 * Run check, health and the optional max-new gate and combine them into one verdict.
 * A baseline drops known findings before the check gate is evaluated, so the effective
 * config (ci.failOn, ci.maxWarnings) and explicit overrides still apply to what remains.
 * Numeric options must already be validated; a non-finite maxNew fails its gate.
 */
export function runCi(graph: CodebaseGraph, rootDir: string, options: CiOptions = {}): CiResult {
  const base = options.base ?? DEFAULT_CI_BASE;
  const newOnly = options.newOnly !== false;
  const { baselineIgnored = 0, ...check } = runCheck(graph, rootDir, {
    configPath: options.configPath,
    failOn: options.failOn,
    gate: newOnly ? "new-only" : "all",
    base,
    production: options.production,
    changedSince: options.changedSince,
    diffFile: options.diffFile,
    baseline: baselineFingerprints(rootDir, options.baseline),
    observe: options.observe,
  });
  const health = computeHealth(graph, { minScore: options.minScore ?? 0 }, { rootDir });
  const changes = computeChanges(graph, "all", rootDir);
  const workspaces = options.changedWorkspaces ? computeWorkspaces(graph, rootDir, { base, changedOnly: true }) : undefined;
  const gates: CiGate[] = [
    { name: "check", verdict: check.verdict, summary: formatSummaryLine(check) },
    { name: "health", verdict: health.verdict, summary: health.summary },
  ];
  if (options.maxNew !== undefined) {
    gates.push({
      name: "max-new",
      verdict: check.findings.length <= options.maxNew ? "pass" : "fail",
      summary: `${String(check.findings.length)} finding(s), limit ${String(options.maxNew)}`,
    });
  }
  const verdict = overallVerdict(gates);

  return {
    verdict,
    exitCode: verdict === "pass" ? 0 : 1,
    base,
    newOnly,
    summary: ciSummary(verdict, gates, check, health, workspaces),
    gates,
    check,
    health,
    changes,
    workspaces,
    baseline: { path: options.baseline, ignoredFindings: baselineIgnored },
  };
}

function ciMarkdown(result: CiResult, format: "markdown" | "pr-comment-github" | "pr-comment-gitlab"): string {
  return [
    "## Codebase Intelligence CI",
    "",
    `**Verdict:** ${result.verdict.toUpperCase()}`,
    `**Base:** \`${result.base}\``,
    `**Mode:** ${result.newOnly ? "new-only" : "all findings"}`,
    result.workspaces ? `**Changed workspaces:** ${result.workspaces.summary}` : "",
    "",
    "| Gate | Verdict | Summary |",
    "|---|---|---|",
    ...result.gates.map((gate) => `| ${gate.name} | ${gate.verdict} | ${gate.summary.replaceAll("|", "\\|")} |`),
    "",
    ...formatFindingsTable(result.check),
    format === "pr-comment-github" ? "<!-- codebase-intelligence:ci-pr-comment-github -->" : "",
    format === "pr-comment-gitlab" ? "<!-- codebase-intelligence:ci-pr-comment-gitlab -->" : "",
  ].filter(Boolean).join("\n");
}

function ciAnnotations(result: CiResult): string {
  const level = result.verdict === "fail" ? "error" : "notice";
  const gates = result.gates.map((gate) => `${gate.name} ${gate.verdict}`).join("; ");
  const verdictLine = `::${level} title=Codebase Intelligence CI::CI ${result.verdict.toUpperCase()} (${gates})`;
  return [formatAnnotations(result.check), verdictLine].filter(Boolean).join("\n");
}

/**
 * Render a CI result. Every format leads with, or carries, the overall CI verdict
 * (`result.verdict`, the same value as the exit code) and never re-states the check
 * gate's own verdict as if it were the overall one. Code Climate output is a bare
 * issue array with no verdict field, so the exit code is its only verdict.
 */
export function formatCiResult(result: CiResult, format: CiFormat = "compact", summary = false): string {
  switch (format) {
    case "json":
      return JSON.stringify(result, null, 2);
    case "sarif":
      return formatSarif(result.check, { verdict: result.verdict });
    case "markdown":
    case "pr-comment-github":
    case "pr-comment-gitlab":
      return ciMarkdown(result, format);
    case "annotations":
      return ciAnnotations(result);
    case "badge":
      return formatBadge(result);
    case "codeclimate":
      return formatCodeClimate(result.check);
    case "compact":
      return summary ? result.summary : [result.summary, ...formatCompactFindings(result.check)].join("\n");
    default:
      return summary ? result.summary : [result.summary, ...formatTextFindings(result.check)].join("\n").trimEnd();
  }
}
