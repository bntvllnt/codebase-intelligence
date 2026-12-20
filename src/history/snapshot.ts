import { execFileSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { baselineFingerprints, type CiOptions, type CiResult } from "../ci/index.js";
import { resolveSetting } from "../rules/engine.js";
import { ALL_RULES } from "../rules/registry.js";
import type {
  CheckObservation,
  CheckScope,
  CodebaseGraph,
  CodebaseIntelligenceConfig,
  FindingHistoryEntryV2,
  HistoryBasis,
  HistoryCoverageBasis,
  HistoryGitRefs,
  HistoryGitShape,
  HistoryScopeFiles,
} from "../types/index.js";
import { buildIdentities, canonicalJson, posixPath, refId, shortHash } from "./identity.js";

interface HistorySnapshotInput {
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

function refNames(rootDir: string, namespace: string): string[] {
  const output = execFileSync("git", ["for-each-ref", "--format=%(refname)", namespace], {
    cwd: rootDir,
    encoding: "utf-8",
    timeout: 5000,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return output.split("\n").filter(Boolean);
}

/**
 * Which refs `git log --all` can see, as counts bucketed to none/one/many (tags: none/some). The bucket
 * is stable across ordinary commits, pushes and new branches, and changes for a single-branch or
 * `--no-tags` clone. Names are counted and dropped, never stored. Null when refs cannot be read.
 */
function gitRefs(rootDir: string, shape: HistoryGitShape): HistoryGitRefs | null {
  if (shape === "non-git") return null;
  try {
    const remoteBranches = refNames(rootDir, "refs/remotes").filter((name) => !name.endsWith("/HEAD")).length;
    const tags = refNames(rootDir, "refs/tags").length;
    return { remoteBranches: remoteBranches === 0 ? "none" : remoteBranches === 1 ? "one" : "many", tags: tags === 0 ? "none" : "some" };
  } catch {
    return null;
  }
}

/** Content hash per file, for files inside the project root only. Content itself is never kept. */
function contentHashes(rootDir: string, files: Iterable<string>): Record<string, string> {
  const hashes: Record<string, string> = {};
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(path.resolve(rootDir));
  } catch {
    return hashes;
  }
  for (const file of new Set(files)) {
    try {
      const real = fs.realpathSync(path.resolve(realRoot, file));
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) continue;
      hashes[shortHash(posixPath(file), 10)] = createHash("sha256").update(fs.readFileSync(real)).digest("hex").slice(0, 16);
    } catch {
      continue;
    }
  }
  return hashes;
}

function rangeSignatures(ranges: CheckScope["ranges"]): Record<string, string> | null {
  if (!ranges) return null;
  return Object.fromEntries(Object.entries(ranges).map(([file, list]) => [shortHash(posixPath(file), 10), shortHash(canonicalJson(list), 10)]));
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
  const baseline = ci.baseline.path ? baselineFingerprints(rootDir, ci.baseline.path) : null;
  const git = gitShape(rootDir);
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
    git,
    gitRefs: gitRefs(rootDir, git),
    scope: {
      gate: scope.gate,
      base: scope.base === null ? null : refId(scope.base),
      changedSince: scope.changedSince === null ? null : refId(scope.changedSince),
      diffFile: scope.diffFile,
      changedWorkspaces: options.changedWorkspaces === true,
      production: scope.production,
      fellBack: scope.fellBack,
      ranges: scope.ranges ? shortHash(canonicalJson(scope.ranges)) : null,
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
  const identities = buildIdentities(ci.check.findings, new Set(analyzedFiles));
  const scopeFiles: HistoryScopeFiles = {
    analyzed: hashedFiles(analyzedFiles),
    filtered: observation.scope.files ? hashedFiles(observation.scope.files) : null,
    ranges: rangeSignatures(observation.scope.ranges),
    contents: contentHashes(input.rootDir, identities.map((identity) => identity.file)),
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
    identities,
    scopeFiles,
    basis: buildBasis(input),
  };
}
