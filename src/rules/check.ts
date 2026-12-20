import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import type {
  CheckObservation,
  CheckResult,
  CheckScope,
  CheckSummary,
  CheckSuppression,
  CodebaseGraph,
  CodebaseIntelligenceConfig,
  Finding,
  FindingAction,
  Verdict,
} from "../types/index.js";
import { loadConfig, type ConfigOverrides } from "../config/index.js";
import { runEngineWithSuppressions, type RuleContext } from "./engine.js";
import { ALL_RULES } from "./registry.js";

function summarize(findings: Finding[], suppressions: CheckSuppression[]): CheckSummary {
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

function computeVerdict(summary: CheckSummary, config: CodebaseIntelligenceConfig): Verdict {
  const failOn = config.ci?.failOn ?? "error";
  const maxWarnings = config.ci?.maxWarnings ?? -1;
  if (summary.error + summary.warn === 0) return "pass";

  let failing = false;
  if (failOn === "error") failing = summary.error > 0;
  else if (failOn === "warn") failing = summary.error > 0 || summary.warn > 0;
  // maxWarnings is an independent count gate, but failOn:"never" disables all gating.
  if (failOn !== "never" && maxWarnings >= 0 && summary.warn > maxWarnings) failing = true;

  return failing ? "fail" : "warn";
}

/**
 * Files changed since baseRef, relative to rootDir (git --relative, so a check target
 * that is a subdirectory of the repo still matches finding paths). Forward-slash
 * normalized. null when git/base is unavailable.
 */
function changedFilesSince(rootDir: string, baseRef: string): Set<string> | null {
  try {
    const out = execFileSync("git", ["diff", "--name-only", "--relative", `${baseRef}...HEAD`], {
      cwd: rootDir,
      encoding: "utf-8",
      timeout: 10000,
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return new Set(out.split("\n").map((l) => l.trim()).filter(Boolean));
  } catch {
    return null;
  }
}

interface ChangedRange {
  start: number;
  end: number;
}

type ChangedRanges = Map<string, ChangedRange[]>;

function emptyRanges(): ChangedRanges {
  return new Map<string, ChangedRange[]>();
}

function addRange(ranges: ChangedRanges, file: string, start: number, count: number): void {
  if (count <= 0) return;
  const normalized = toPosix(file);
  const list = ranges.get(normalized) ?? [];
  const end = start + count - 1;
  list.push({ start, end });
  ranges.set(normalized, list);
}

function parseUnifiedDiff(diff: string): ChangedRanges {
  const ranges = emptyRanges();
  let currentFile: string | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice("+++ b/".length).trim();
      continue;
    }
    if (line.startsWith("+++ ")) {
      const candidate = line.slice("+++ ".length).trim();
      currentFile = candidate === "/dev/null" ? null : candidate.replace(/^b\//, "");
      continue;
    }
    if (!currentFile || !line.startsWith("@@")) continue;
    const match = /\+(\d+)(?:,(\d+))?/.exec(line);
    if (!match) continue;
    const parsedCount = Number.parseInt(match[2], 10);
    const count = Number.isNaN(parsedCount) ? 1 : parsedCount;
    addRange(ranges, currentFile, Number.parseInt(match[1], 10), count);
  }
  return ranges;
}

function changedRangesSince(rootDir: string, baseRef: string): ChangedRanges | null {
  try {
    const out = execFileSync("git", ["diff", "--unified=0", "--relative", `${baseRef}...HEAD`], {
      cwd: rootDir,
      encoding: "utf-8",
      timeout: 10000,
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return parseUnifiedDiff(out);
  } catch {
    return null;
  }
}

function changedRangesFromDiffFile(rootDir: string, diffFile: string): ChangedRanges | null {
  try {
    const resolved = path.resolve(rootDir, diffFile);
    return parseUnifiedDiff(fs.readFileSync(resolved, "utf-8"));
  } catch {
    return null;
  }
}

/** Normalize a finding path to forward slashes for comparison with git output. */
function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** True for test, story and declaration paths that `--production` drops from the check. */
export function isTestOrDevPath(file: string): boolean {
  const normalized = toPosix(file);
  return normalized.includes("__tests__/")
    || normalized.includes("/tests/")
    || normalized.startsWith("tests/")
    || /\.(?:test|spec|stories)\.[cm]?[tj]sx?$/.test(normalized)
    || normalized.endsWith(".d.ts");
}

/** Per-file ranges with overlapping and touching ranges merged, so equal coverage always compares equal. */
function normalizeRanges(ranges: ChangedRanges, files: ReadonlySet<string>): NonNullable<CheckScope["ranges"]> {
  const normalized: NonNullable<CheckScope["ranges"]> = {};
  for (const file of [...files].sort()) {
    const sorted = [...(ranges.get(file) ?? [])].sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: ChangedRange[] = [];
    for (const range of sorted) {
      const last = merged.at(-1);
      if (last && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    normalized[file] = merged;
  }
  return normalized;
}

function findingInRanges(finding: Finding, ranges: ChangedRanges): boolean {
  const list = ranges.get(toPosix(finding.file));
  if (!list) return false;
  const start = finding.line;
  const end = finding.endLine ?? finding.line;
  return list.some((range) => start <= range.end && end >= range.start);
}

function suppressionsInRanges(suppression: CheckSuppression, ranges: ChangedRanges): boolean {
  const list = ranges.get(toPosix(suppression.file));
  if (!list) return false;
  const line = suppression.targetLine ?? suppression.line;
  return list.some((range) => line >= range.start && line <= range.end);
}

function defaultActionFor(finding: Finding): FindingAction {
  return {
    kind: "inspect-file",
    auto_fixable: false,
    command: `codebase-intelligence file . ${finding.file}`,
    reason: `${finding.ruleId} at ${finding.file}:${String(finding.line)}`,
  };
}

function withActions(findings: Finding[]): Finding[] {
  return findings.map((finding) => {
    if (finding.actions && finding.actions.length > 0) return finding;
    return { ...finding, actions: [defaultActionFor(finding)] };
  });
}

/** Config overrides plus run-time inputs that filter findings before the verdict is computed. */
interface CheckOptions extends ConfigOverrides {
  /** Fingerprints of known findings to drop. The verdict is computed from what remains. */
  baseline?: ReadonlySet<string>;
  /** Called once with the effective config, the scope and the baseline actually applied, after any fallback to a full check. */
  observe?: (observation: CheckObservation) => void;
}

/**
 * Run the rules engine against an analyzed graph and return findings + verdict.
 * Loads config (discovery or overrides.configPath) — throws ConfigError on bad config.
 *
 * When config.ci.gate is "new-only", findings are filtered to files changed since
 * config.ci.base (file-level new-vs-base gating; assumes rootDir is the repo root).
 * Source reads are confined to rootDir (symlinks resolving outside are dropped).
 *
 * When overrides.baseline is given, matching findings are dropped before the summary and
 * verdict are computed, so config.ci.failOn and config.ci.maxWarnings (and CLI overrides of
 * them) apply to the findings that remain. result.baselineIgnored counts the dropped findings.
 */
export function runCheck(
  graph: CodebaseGraph,
  rootDir: string,
  overrides?: CheckOptions,
): CheckResult {
  const { config, configPath } = loadConfig(rootDir, overrides);
  const resolvedRoot = path.resolve(rootDir);
  let realRoot = resolvedRoot;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    /* root not resolvable — keep the lexical path */
  }

  const fileRelPaths = graph.nodes.filter((n) => n.type === "file").map((n) => n.id);
  const cache = new Map<string, string | null>();
  const sourceOf = (rel: string): string | null => {
    if (cache.has(rel)) return cache.get(rel) ?? null;
    let text: string | null = null;
    try {
      const real = fs.realpathSync(path.resolve(realRoot, rel));
      // Confinement: never read a path (or symlink target) outside the project root.
      if (real === realRoot || real.startsWith(realRoot + path.sep)) {
        text = fs.readFileSync(real, "utf-8");
      }
    } catch {
      text = null;
    }
    cache.set(rel, text);
    return text;
  };

  const ctx: RuleContext = { graph, rootDir: resolvedRoot, config, fileRelPaths, sourceOf };
  const engineResult = runEngineWithSuppressions(ctx, ALL_RULES, config);
  let findings = engineResult.findings;
  let suppressions = engineResult.suppressions;
  const fellBack: CheckScope["fellBack"] = [];
  let keptFiles: Set<string> | null = null;

  if (config.ci?.gate === "new-only") {
    const base = config.ci.base;
    if (!base) {
      process.stderr.write("Warning: gate 'new-only' requires a base ref (--base); running full check.\n");
      fellBack.push("new-only");
    } else {
      const changed = changedFilesSince(resolvedRoot, base);
      if (changed === null) {
        process.stderr.write(`Warning: could not diff against '${base}'; running full check.\n`);
        fellBack.push("new-only");
      } else {
        findings = findings.filter((f) => changed.has(toPosix(f.file)));
        suppressions = suppressions.filter((suppression) => changed.has(toPosix(suppression.file)));
        keptFiles = changed;
      }
    }
  }

  const diffRanges = overrides?.diffFile
    ? changedRangesFromDiffFile(resolvedRoot, overrides.diffFile)
    : overrides?.changedSince
      ? changedRangesSince(resolvedRoot, overrides.changedSince)
      : null;
  if (overrides?.diffFile && diffRanges === null) {
    process.stderr.write(`Warning: could not read diff file '${overrides.diffFile}'; running full check.\n`);
    fellBack.push("diff-file");
  }
  if (overrides?.changedSince && !overrides.diffFile && diffRanges === null) {
    process.stderr.write(`Warning: could not diff against '${overrides.changedSince}'; running full check.\n`);
    fellBack.push("changed-since");
  }
  let appliedRanges: CheckScope["ranges"] = null;
  if (diffRanges) {
    findings = findings.filter((f) => findingInRanges(f, diffRanges));
    suppressions = suppressions.filter((suppression) => suppressionsInRanges(suppression, diffRanges));
    const rangedFiles = [...diffRanges.keys()];
    const narrowedBy = keptFiles;
    keptFiles = new Set(narrowedBy ? rangedFiles.filter((file) => narrowedBy.has(file)) : rangedFiles);
    appliedRanges = normalizeRanges(diffRanges, keptFiles);
  }

  if (config.ci?.production === true) {
    findings = findings.filter((f) => !isTestOrDevPath(f.file));
    suppressions = suppressions.filter((suppression) => !isTestOrDevPath(suppression.file));
  }

  const baseline = overrides?.baseline;
  const beforeBaseline = findings.length;
  if (baseline) findings = findings.filter((f) => !baseline.has(f.fingerprint));

  findings = withActions(findings);
  const summary = summarize(findings, suppressions);
  const verdict = computeVerdict(summary, config);
  overrides?.observe?.({
    config,
    scope: {
      gate: config.ci?.gate === "new-only" ? "new-only" : "all",
      base: config.ci?.gate === "new-only" ? config.ci.base ?? null : null,
      changedSince: overrides.diffFile === undefined ? overrides.changedSince ?? null : null,
      diffFile: overrides.diffFile !== undefined,
      production: config.ci?.production === true,
      fellBack,
      files: keptFiles ? [...keptFiles].sort() : null,
      ranges: appliedRanges,
    },
    baseline: baseline ?? new Set<string>(),
  });
  return {
    findings,
    suppressions,
    summary,
    verdict,
    configPath,
    ...(baseline ? { baselineIgnored: beforeBaseline - findings.length } : {}),
  };
}

/** Process exit code for a check result: 1 on fail, 0 otherwise. (Config errors → 2, handled by the CLI.) */
export function exitCodeFor(result: CheckResult): number {
  return result.verdict === "fail" ? 1 : 0;
}
