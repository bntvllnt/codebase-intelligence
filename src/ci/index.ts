import fs from "fs";
import path from "path";
import { z } from "zod";
import type { CheckResult, CodebaseGraph, OutputFormat, Verdict } from "../types/index.js";
import { ConfigError, loadConfig } from "../config/index.js";
import {
  configNote,
  isConfigSource,
  resolveBaseline,
  resolveCiBase,
  resolveCiMinScore,
  resolveCiMode,
  resolveMaxNew,
  type GateSource,
  type ResolvedGate,
} from "../config/gates.js";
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

export type CiFormat = OutputFormat;
export type CiExitCode = 0 | 1;

/**
 * Explicit settings for one `ci` run. A field left undefined falls through to the config file and
 * then the built-in default, in the order documented in `config/gates.ts`.
 */
export interface CiOptions {
  configPath?: string;
  base?: string;
  /** True for `--new-only`, false for `--all`, undefined to use `ci.gate` or the new-only default. */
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
}

export interface CiGate {
  name: string;
  verdict: Verdict;
  summary: string;
  /** The numeric limit this gate applied: a minimum score for `health`, a finding count for `max-new`. */
  threshold?: number;
  thresholdSource?: GateSource;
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
    source?: GateSource;
    ignoredFindings: number;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const BASELINE_FORMS = `(expected an array of fingerprints, {"fingerprints": [...]} or {"findings": [{"fingerprint": ...}]})`;

/** A fingerprint is an opaque id, so any string with a visible character is valid. */
const fingerprintSchema = z
  .string({ error: "expected a non-blank string" })
  .refine((value) => value.trim().length > 0, { error: "expected a non-blank string" });
const fingerprintList = z.array(fingerprintSchema);

/** The two object forms. Extra fields are ignored, so real `check --format json` output is accepted. */
const baselineObjectSchema = z.object({
  fingerprints: fingerprintList.optional(),
  findings: z.array(z.object({ fingerprint: fingerprintSchema })).optional(),
});

type BaselineRead = { ok: true; fingerprints: string[] } | { ok: false; problem: string };

function entryPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((label, key) => {
    if (typeof key === "number") return `${label}[${String(key)}]`;
    return label === "" ? String(key) : `${label}.${String(key)}`;
  }, "");
}

function invalidEntry(issue: z.core.$ZodIssue): BaselineRead {
  return { ok: false, problem: `has an invalid entry at ${entryPath(issue.path)} (${issue.message})` };
}

/**
 * The fingerprints in a parsed baseline file: a list of fingerprints, `{ "fingerprints": [...] }`, or
 * `{ "findings": [{ "fingerprint": ... }] }`. Every entry must be valid. One bad entry rejects the
 * whole file, because dropping it would silently turn a typo into a smaller baseline.
 */
function readFingerprints(parsed: unknown): BaselineRead {
  if (Array.isArray(parsed)) {
    const list = fingerprintList.safeParse(parsed);
    return list.success ? { ok: true, fingerprints: list.data } : invalidEntry(list.error.issues[0]);
  }
  const noList: BaselineRead = { ok: false, problem: "has no fingerprint list" };
  if (!isRecord(parsed)) return noList;
  const object = baselineObjectSchema.safeParse(parsed);
  if (!object.success) return invalidEntry(object.error.issues[0]);
  const { fingerprints, findings } = object.data;
  if (fingerprints === undefined && findings === undefined) return noList;
  return { ok: true, fingerprints: [...(fingerprints ?? []), ...(findings ?? []).map((finding) => finding.fingerprint)] };
}

/**
 * Read the baseline file named by a flag or the config. A baseline that cannot be used is an error,
 * never an empty baseline: an empty one would let every known finding fail the gate again, or hide
 * that the file was never read. An empty list is valid and matches nothing.
 * @throws {ConfigError} when the file is missing, is not a file, is not JSON, has no fingerprint list, or has any invalid entry.
 */
function loadBaseline(rootDir: string, baseline: ResolvedGate<string>): Set<string> {
  const label = baseline.source === "flag" ? "--baseline" : "baseline (config)";
  const resolved = path.resolve(rootDir, baseline.value);
  if (!fs.existsSync(resolved)) throw new ConfigError(`${label}: baseline file not found: ${baseline.value}`);
  if (!fs.statSync(resolved).isFile()) throw new ConfigError(`${label}: baseline is not a file: ${baseline.value}`);

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, "utf-8"));
  } catch {
    throw new ConfigError(`${label}: baseline file is not valid JSON: ${baseline.value}`);
  }
  const read = readFingerprints(parsed);
  if (!read.ok) throw new ConfigError(`${label}: baseline file ${read.problem}: ${baseline.value} ${BASELINE_FORMS}`);
  return new Set(read.fingerprints);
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
  return `CI ${verdict.toUpperCase()} [${gateList}]: ${formatSummaryCounts(check)}; health ${health.score.toFixed(2)}/${String(health.minScore)}${configNote(health.minScoreSource)}.${workspaces ? ` ${workspaces.summary}` : ""}`;
}

/**
 * Run check, health and the optional max-new gate and combine them into one verdict.
 * Every gate value comes from `config/gates.ts`: explicit option, then the config file, then the
 * default. A baseline drops known findings before the check gate is evaluated, so the effective
 * config (ci.failOn, ci.maxWarnings) and explicit overrides still apply to what remains.
 * Numeric options must already be validated.
 * @throws {ConfigError} on an invalid config file or a baseline that cannot be read.
 */
export function runCi(graph: CodebaseGraph, rootDir: string, options: CiOptions = {}): CiResult {
  const { config } = loadConfig(rootDir, { configPath: options.configPath });
  const base = resolveCiBase(config, options.base);
  const mode = resolveCiMode(config, options.newOnly === undefined ? undefined : options.newOnly ? "new-only" : "all");
  const minScore = resolveCiMinScore(config, options.minScore);
  const maxNew = resolveMaxNew(config, options.maxNew);
  const baselineGate = resolveBaseline(config, options.baseline);
  const baseline = baselineGate ? loadBaseline(rootDir, baselineGate) : undefined;

  const { baselineIgnored = 0, ...check } = runCheck(graph, rootDir, {
    configPath: options.configPath,
    failOn: options.failOn,
    gate: mode,
    base,
    production: options.production,
    changedSince: options.changedSince,
    diffFile: options.diffFile,
    baseline,
  });
  const health = computeHealth(graph, { minScore: minScore.value, minScoreSource: minScore.source }, { rootDir });
  const changes = computeChanges(graph, "all", rootDir);
  const workspaces = options.changedWorkspaces ? computeWorkspaces(graph, rootDir, { base, changedOnly: true }) : undefined;
  const gates: CiGate[] = [
    { name: "check", verdict: check.verdict, summary: formatSummaryLine(check) },
    { name: "health", verdict: health.verdict, summary: health.summary, threshold: health.minScore, thresholdSource: health.minScoreSource },
  ];
  if (maxNew) {
    gates.push({
      name: "max-new",
      verdict: check.findings.length <= maxNew.value ? "pass" : "fail",
      summary: `${String(check.findings.length)} finding(s), limit ${String(maxNew.value)}${configNote(maxNew.source)}`,
      threshold: maxNew.value,
      thresholdSource: maxNew.source,
    });
  }
  const verdict = overallVerdict(gates);

  return {
    verdict,
    exitCode: verdict === "pass" ? 0 : 1,
    base,
    newOnly: mode === "new-only",
    summary: ciSummary(verdict, gates, check, health, workspaces),
    gates,
    check,
    health,
    changes,
    workspaces,
    baseline: { path: baselineGate?.value, source: baselineGate?.source, ignoredFindings: baselineIgnored },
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

/** A gate as the annotation line names it; a config-set threshold is shown with its source. */
function annotationGate(gate: CiGate): string {
  const set = gate.thresholdSource !== undefined && isConfigSource(gate.thresholdSource);
  return `${gate.name} ${gate.verdict}${set ? ` [${String(gate.thresholdSource)}=${String(gate.threshold)}]` : ""}`;
}

function ciAnnotations(result: CiResult): string {
  const level = result.verdict === "fail" ? "error" : "notice";
  const gates = result.gates.map(annotationGate).join("; ");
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
