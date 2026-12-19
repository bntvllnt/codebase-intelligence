import fs from "fs";
import path from "path";
import type { CheckResult, CheckSuppression, CodebaseGraph, Finding } from "../types/index.js";
import { loadConfig, type ConfigOverrides } from "../config/index.js";
import {
  changedFilesSince,
  changedRangesFromDiffFile,
  changedRangesSince,
  filterFindingsByRanges,
  filterSuppressionsByRanges,
  isTestOrDevPath,
  keepChangedFiles,
  type ChangedRanges,
} from "./check-filters.js";
import { computeVerdict, summarize, withActions } from "./check-verdict.js";
import { runEngineWithSuppressions, type RuleContext } from "./engine.js";
import { ALL_RULES } from "./registry.js";

interface Scoped {
  findings: Finding[];
  suppressions: CheckSuppression[];
}

function resolveRealRoot(rootDir: string): string {
  try {
    return fs.realpathSync(rootDir);
  } catch {
    return rootDir;
  }
}

/** Source reader that never reads a path (or symlink target) outside the project root. */
function createConfinedSourceReader(realRoot: string): (rel: string) => string | null {
  const cache = new Map<string, string | null>();
  return (rel) => {
    if (cache.has(rel)) return cache.get(rel) ?? null;
    let text: string | null = null;
    try {
      const real = fs.realpathSync(path.resolve(realRoot, rel));
      if (real === realRoot || real.startsWith(realRoot + path.sep)) {
        text = fs.readFileSync(real, "utf-8");
      }
    } catch {
      text = null;
    }
    cache.set(rel, text);
    return text;
  };
}

function applyNewOnlyGate(scoped: Scoped, rootDir: string, base: string | undefined): Scoped {
  if (!base) {
    process.stderr.write("Warning: gate 'new-only' requires a base ref (--base); running full check.\n");
    return scoped;
  }
  const changed = changedFilesSince(rootDir, base);
  if (changed === null) {
    process.stderr.write(`Warning: could not diff against '${base}'; running full check.\n`);
    return scoped;
  }
  return {
    findings: keepChangedFiles(scoped.findings, changed),
    suppressions: keepChangedFiles(scoped.suppressions, changed),
  };
}

function resolveDiffRanges(rootDir: string, overrides: ConfigOverrides | undefined): ChangedRanges | null {
  const diffFile = overrides?.diffFile;
  const changedSince = overrides?.changedSince;
  let ranges: ChangedRanges | null = null;
  if (diffFile) ranges = changedRangesFromDiffFile(rootDir, diffFile);
  else if (changedSince) ranges = changedRangesSince(rootDir, changedSince);

  if (diffFile && ranges === null) {
    process.stderr.write(`Warning: could not read diff file '${diffFile}'; running full check.\n`);
  }
  if (changedSince && ranges === null) {
    process.stderr.write(`Warning: could not diff against '${changedSince}'; running full check.\n`);
  }
  return ranges;
}

function applyDiffGate(scoped: Scoped, ranges: ChangedRanges | null): Scoped {
  if (!ranges) return scoped;
  return {
    findings: filterFindingsByRanges(scoped.findings, ranges),
    suppressions: filterSuppressionsByRanges(scoped.suppressions, ranges),
  };
}

function applyProductionFilter(scoped: Scoped): Scoped {
  return {
    findings: scoped.findings.filter((f) => !isTestOrDevPath(f.file)),
    suppressions: scoped.suppressions.filter((suppression) => !isTestOrDevPath(suppression.file)),
  };
}

/**
 * Run the rules engine against an analyzed graph and return findings + verdict.
 * Loads config (discovery or overrides.configPath) — throws ConfigError on bad config.
 *
 * When config.ci.gate is "new-only", findings are filtered to files changed since
 * config.ci.base (file-level new-vs-base gating; assumes rootDir is the repo root).
 * Source reads are confined to rootDir (symlinks resolving outside are dropped).
 */
export function runCheck(
  graph: CodebaseGraph,
  rootDir: string,
  overrides?: ConfigOverrides,
): CheckResult {
  const { config, configPath } = loadConfig(rootDir, overrides);
  const resolvedRoot = path.resolve(rootDir);

  const ctx: RuleContext = {
    graph,
    rootDir: resolvedRoot,
    config,
    fileRelPaths: graph.nodes.filter((n) => n.type === "file").map((n) => n.id),
    sourceOf: createConfinedSourceReader(resolveRealRoot(resolvedRoot)),
  };
  let scoped: Scoped = runEngineWithSuppressions(ctx, ALL_RULES, config);

  if (config.ci?.gate === "new-only") scoped = applyNewOnlyGate(scoped, resolvedRoot, config.ci.base);
  scoped = applyDiffGate(scoped, resolveDiffRanges(resolvedRoot, overrides));
  if (config.ci?.production === true) scoped = applyProductionFilter(scoped);

  const findings = withActions(scoped.findings);
  const summary = summarize(findings, scoped.suppressions);
  return {
    findings,
    suppressions: scoped.suppressions,
    summary,
    verdict: computeVerdict(summary, config),
    configPath,
  };
}

/** Process exit code for a check result: 1 on fail, 0 otherwise. (Config errors → 2, handled by the CLI.) */
export function exitCodeFor(result: CheckResult): number {
  return result.verdict === "fail" ? 1 : 0;
}
