import { execFileSync } from "child_process";
import { baselineFingerprints, type CiOptions, type CiResult } from "../ci/index.js";
import { resolveSetting } from "../rules/engine.js";
import { ALL_RULES } from "../rules/registry.js";
import type {
  CheckObservation,
  CodebaseGraph,
  CodebaseIntelligenceConfig,
  FindingHistoryEntryV2,
  HistoryBasis,
  HistoryCoverageBasis,
  HistoryGitShape,
  HistoryScopeFiles,
} from "../types/index.js";
import { buildIdentities, canonicalJson, posixPath, shortHash } from "./identity.js";

export interface HistorySnapshotInput {
  rootDir: string;
  toolVersion: string;
  graph: CodebaseGraph;
  ci: CiResult;
  options: CiOptions;
  observation: CheckObservation;
}

function gitOutput(rootDir: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: rootDir,
    encoding: "utf-8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

/** Clone shape drives churn, which feeds the health score; the tips of refs are deliberately not recorded. */
function gitShape(rootDir: string): HistoryGitShape {
  try {
    if (gitOutput(rootDir, ["rev-parse", "--is-inside-work-tree"]) !== "true") return "non-git";
    return gitOutput(rootDir, ["rev-parse", "--is-shallow-repository"]) === "true" ? "shallow" : "full";
  } catch {
    return "non-git";
  }
}

function coverageBasis(measured: number, estimated: number): HistoryCoverageBasis {
  if (measured === 0) return "static";
  return estimated > 0 ? "partial" : "measured";
}

/** Effective severity and options of every registered rule, so a rule default changing also changes the hash. */
function effectiveRules(config: CodebaseIntelligenceConfig): Array<[string, string, Record<string, unknown> | null]> {
  return ALL_RULES.map((rule) => {
    const { severity, options } = resolveSetting(config.rules?.[rule.id], rule.defaultSeverity);
    return [rule.id, severity, options ?? null];
  });
}

function buildBasis({ rootDir, toolVersion, graph, ci, options, observation }: HistorySnapshotInput): HistoryBasis {
  const { config, scope } = observation;
  const { coverage } = ci.health;
  const baseline = options.baseline ? baselineFingerprints(rootDir, options.baseline) : null;
  return {
    toolVersion,
    analysisMode: graph.stats.analysisMode,
    coverage: { source: coverage.source, basis: coverageBasis(coverage.measuredFiles, coverage.estimatedFiles) },
    config: {
      analysis: shortHash(
        canonicalJson({ root: config.root, include: config.include, exclude: config.exclude, entry: config.entry, ignore: config.ignore }),
      ),
      rules: shortHash(canonicalJson({ rules: effectiveRules(config), boundaries: config.boundaries })),
    },
    baseline: { hash: baseline ? shortHash([...baseline].sort().join("\n")) : null, ignored: ci.baseline.ignoredFindings },
    git: gitShape(rootDir),
    scope: {
      gate: scope.gate,
      base: scope.base,
      changedSince: scope.changedSince,
      diffFile: scope.diffFile,
      changedWorkspaces: options.changedWorkspaces === true,
      production: scope.production,
      fellBack: scope.fellBack,
    },
    gates: {
      failOn: config.ci?.failOn ?? "error",
      maxWarnings: config.ci?.maxWarnings ?? -1,
      minScore: ci.health.minScore,
      maxNew: options.maxNew ?? null,
      overrides: { minScore: options.minScore ?? null, maxNew: options.maxNew ?? null, failOn: options.failOn ?? null },
    },
  };
}

function hashedFiles(files: Iterable<string>): string[] {
  return [...new Set([...files].map((file) => shortHash(posixPath(file), 10)))].sort();
}

/**
 * Build a schema 2 history entry from a finished CI run. It stores verdicts, health evidence,
 * counts, hashed finding identities and the comparability basis. It never stores finding
 * messages, source text or config contents.
 */
export function buildHistoryEntry(input: HistorySnapshotInput): FindingHistoryEntryV2 {
  const { graph, ci, observation } = input;
  const analyzedFiles = graph.nodes.filter((node) => node.type === "file").map((node) => posixPath(node.id));
  const scopeFiles: HistoryScopeFiles = {
    analyzed: hashedFiles(analyzedFiles),
    filtered: observation.scope.files ? hashedFiles(observation.scope.files) : null,
  };
  return {
    schema: 2,
    timestamp: new Date().toISOString(),
    verdict: ci.check.verdict,
    summary: ci.check.summary,
    fingerprints: ci.check.findings.map((finding) => finding.fingerprint).sort(),
    overallVerdict: ci.verdict,
    healthVerdict: ci.health.verdict,
    checkVerdict: ci.check.verdict,
    gates: ci.gates.map((gate) => ({ name: gate.name, verdict: gate.verdict })),
    health: {
      score: ci.health.score,
      minScore: ci.health.minScore,
      scoreGap: ci.health.feedback.scoreGap,
      coverage: {
        source: ci.health.coverage.source,
        measured: ci.health.coverage.measuredFiles,
        estimated: ci.health.coverage.estimatedFiles,
        total: ci.health.coverage.totalFiles,
      },
    },
    identities: buildIdentities(ci.check.findings, new Set(analyzedFiles)),
    scopeFiles,
    basis: buildBasis(input),
  };
}
