import { createHash } from "crypto";
import type {
  CodebaseGraph,
  CodebaseIntelligenceConfig,
  CheckSuppression,
  Finding,
  FindingAction,
  FindingConfidence,
  FindingSeverity,
  RuleSetting,
  Severity,
} from "../types/index.js";
import {
  emptySuppressions,
  matchingDirective,
  parseSuppressions,
  ruleSetToIds,
  suppressionMessage,
  toCheckSuppression,
  type FileSuppressions,
  type SuppressionDirectiveState,
} from "./suppressions.js";
import { errorMessage } from "../error-message.js";

/** Read-only context handed to every rule. */
export interface RuleContext {
  graph: CodebaseGraph;
  rootDir: string;
  config: CodebaseIntelligenceConfig;
  /** Relative paths of every parsed file (file nodes). */
  fileRelPaths: string[];
  /** Lazily read + cached source for a file, or null if unreadable. */
  sourceOf: (relPath: string) => string | null;
}

/** What a rule emits. The engine adds severity + fingerprint. */
export interface ReportedFinding {
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  kind?: string;
  confidence?: FindingConfidence;
  message: string;
  evidence?: string[];
  actions?: FindingAction[];
}

export interface Rule {
  id: string;
  meta: { description: string; category: string; fixable: boolean };
  defaultSeverity: Severity;
  /** Each rule normalizes its own raw options (validated loosely by the config schema). */
  run: (ctx: RuleContext, options: Record<string, unknown> | undefined) => ReportedFinding[];
}

export interface EngineResult {
  findings: Finding[];
  suppressions: CheckSuppression[];
}

interface SuppressionIndex {
  forFile: (file: string) => FileSuppressions;
  all: () => FileSuppressions[];
}

const STALE_SUPPRESSION_RULE_ID = "no-stale-suppressions";

export function normalizeSeverity(value: Severity | 0 | 1 | 2): Severity {
  if (value === 0) return "off";
  if (value === 1) return "warn";
  if (value === 2) return "error";
  return value;
}

function resolveSetting(
  setting: RuleSetting | undefined,
  fallback: Severity,
): { severity: Severity; options: Record<string, unknown> | undefined } {
  if (setting === undefined) return { severity: fallback, options: undefined };
  if (Array.isArray(setting)) return { severity: normalizeSeverity(setting[0]), options: setting[1] };
  return { severity: normalizeSeverity(setting), options: undefined };
}

/**
 * Per-finding identifier. Position-derived (includes line) so it is unique within a file;
 * it shifts when earlier lines are added/removed, so it is emitted as a SARIF
 * partialFingerprint, not a stable cross-revision baseline key.
 */
function fingerprint(ruleId: string, file: string, line: number, message: string): string {
  return createHash("sha1").update(`${ruleId}|${file}|${String(line)}|${message}`).digest("hex").slice(0, 12);
}

function compareFindings(a: Finding, b: Finding): number {
  return a.file.localeCompare(b.file) || a.line - b.line || a.ruleId.localeCompare(b.ruleId);
}

function createSuppressionIndex(ctx: RuleContext): SuppressionIndex {
  const cache = new Map<string, FileSuppressions>();
  const forFile = (file: string): FileSuppressions => {
    const cached = cache.get(file);
    if (cached) return cached;
    const source = ctx.sourceOf(file);
    const parsed = source ? parseSuppressions(source, file) : emptySuppressions();
    cache.set(file, parsed);
    return parsed;
  };
  return { forFile, all: () => [...cache.values()] };
}

/**
 * Run one rule. A failing rule drops to zero findings rather than crashing the whole run,
 * but it is surfaced so a broken rule is never a silent false-negative in CI.
 */
function runRule(rule: Rule, ctx: RuleContext, options: Record<string, unknown> | undefined): ReportedFinding[] {
  try {
    return rule.run(ctx, options);
  } catch (err) {
    const reason = errorMessage(err);
    process.stderr.write(`Warning: rule '${rule.id}' threw during analysis (${reason}); its findings are omitted.\n`);
    return [];
  }
}

function toFinding(rule: Rule, severity: FindingSeverity, reported: ReportedFinding): Finding {
  return {
    ruleId: rule.id,
    severity,
    kind: reported.kind,
    confidence: reported.confidence,
    file: reported.file,
    line: reported.line,
    column: reported.column,
    endLine: reported.endLine,
    endColumn: reported.endColumn,
    message: reported.message,
    evidence: reported.evidence,
    actions: reported.actions,
    fingerprint: fingerprint(rule.id, reported.file, reported.line, reported.message),
  };
}

function collectRuleFindings(
  ctx: RuleContext,
  rules: Rule[],
  config: CodebaseIntelligenceConfig,
  suppressions: SuppressionIndex,
): Finding[] {
  const out: Finding[] = [];
  for (const rule of rules) {
    const { severity, options } = resolveSetting(config.rules?.[rule.id], rule.defaultSeverity);
    if (severity === "off") continue;

    for (const reported of runRule(rule, ctx, options)) {
      const directive = matchingDirective(suppressions.forFile(reported.file), reported.line, rule.id);
      if (directive) {
        directive.suppressed += 1;
        directive.suppressedRuleIds.add(rule.id);
        continue;
      }
      out.push(toFinding(rule, severity, reported));
    }
  }
  return out;
}

function staleSuppressionFinding(directive: SuppressionDirectiveState, severity: Severity): Finding {
  const message = suppressionMessage(directive, "stale");
  return {
    ruleId: STALE_SUPPRESSION_RULE_ID,
    severity: severity === "error" ? "error" : "warn",
    kind: "stale-suppression",
    confidence: "high",
    file: directive.file,
    line: directive.line,
    column: 1,
    message,
    evidence: [
      `directive=${directive.directive}`,
      directive.targetLine ? `targetLine=${String(directive.targetLine)}` : "scope=file",
      directive.rules === "all" ? "rules=all" : `rules=${ruleSetToIds(directive.rules).join(",")}`,
    ],
    fingerprint: fingerprint(STALE_SUPPRESSION_RULE_ID, directive.file, directive.line, message),
  };
}

function compareDirectives(a: SuppressionDirectiveState, b: SuppressionDirectiveState): number {
  return a.file.localeCompare(b.file) || a.line - b.line || a.directive.localeCompare(b.directive);
}

/**
 * Run every enabled rule and return findings with severity + fingerprint applied,
 * after dropping anything covered by ci-ignore suppressions. Deterministically sorted.
 */
export function runEngine(
  ctx: RuleContext,
  rules: Rule[],
  config: CodebaseIntelligenceConfig,
): Finding[] {
  return runEngineWithSuppressions(ctx, rules, config).findings;
}

/**
 * Run enabled rules and return findings plus active/stale suppression metadata.
 */
export function runEngineWithSuppressions(
  ctx: RuleContext,
  rules: Rule[],
  config: CodebaseIntelligenceConfig,
): EngineResult {
  const index = createSuppressionIndex(ctx);
  const out = collectRuleFindings(ctx, rules, config, index);
  out.sort(compareFindings);

  for (const file of ctx.fileRelPaths) index.forFile(file);

  const staleSeverity = resolveSetting(config.rules?.[STALE_SUPPRESSION_RULE_ID], "warn").severity;
  const suppressions = index.all()
    .flatMap((supp) => supp.directives)
    .sort(compareDirectives)
    .map((directive) => {
      const status: CheckSuppression["status"] = directive.suppressed > 0 ? "active" : "stale";
      if (status === "stale" && staleSeverity !== "off") {
        out.push(staleSuppressionFinding(directive, staleSeverity));
      }
      return toCheckSuppression(directive, status);
    });

  out.sort(compareFindings);
  return { findings: out, suppressions };
}
