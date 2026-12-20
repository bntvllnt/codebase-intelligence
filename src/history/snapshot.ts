import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import type { CiOptions, CiResult } from "../ci/index.js";
import { resolveSetting } from "../rules/engine.js";
import { ALL_RULES } from "../rules/registry.js";
import type {
  CheckObservation,
  CheckScope,
  CodebaseGraph,
  CodebaseIntelligenceConfig,
  FindingHistoryEntryV2,
  GitBasis,
  HistoryBasis,
  HistoryCoverageBasis,
  HistoryRefId,
  HistoryScopeFiles,
} from "../types/index.js";
import { buildIdentities, canonicalJson, posixPath, shortHash } from "./identity.js";
import { scopeRefId } from "./refs.js";
import { isSchema2, parseHistoryEntry } from "./schema.js";
import { historyFilePath, loadHistoryKey, readHistoryFile } from "./store.js";

interface HistorySnapshotInput {
  rootDir: string;
  toolVersion: string;
  graph: CodebaseGraph;
  ci: CiResult;
  options: CiOptions;
  observation: CheckObservation;
  /** The git state the graph's churn was measured against, taken when its index was built. */
  gitBasis: GitBasis;
}

/**
 * Hash of the baseline set ci actually applied. The set is serialized as a sorted JSON array, so the
 * boundary between IDs is part of the hash: `["a\nb"]` and `["a","b"]` differ, while the order of the
 * IDs, and duplicates, do not matter (the set already has none).
 */
function appliedBaselineHash(applied: ReadonlySet<string>): string {
  return shortHash(JSON.stringify([...applied].sort()));
}

/** Whether an earlier entry recorded a named ref, whose hash only the key can reproduce. */
function recordsNamedRefs(rootDir: string): boolean {
  try {
    return readHistoryFile(historyFilePath(rootDir)).items.some((item) => {
      const entry = parseHistoryEntry(item);
      return entry !== null && isSchema2(entry) && [entry.basis.scope.base, entry.basis.scope.changedSince].some((ref) => ref?.kind === "ref");
    });
  } catch {
    return false;
  }
}

/**
 * The base and changed-since selectors as stored identities. Only a named ref needs the key, so a run that
 * scopes by anything else never creates one. A key that had to be remade is reported: a lost key makes the
 * named refs recorded earlier read as a changed scope, and the user should know the cause.
 */
function scopeRefs(rootDir: string, scope: CheckScope, warnings: string[]): { base: HistoryRefId | null; changedSince: HistoryRefId | null } {
  const used: { key: ReturnType<typeof loadHistoryKey> | null } = { key: null };
  const key = (): string => {
    used.key ??= loadHistoryKey(historyFilePath(rootDir));
    return used.key.key;
  };
  const refs = {
    base: scope.base === null ? null : scopeRefId(scope.base, rootDir, key),
    changedSince: scope.changedSince === null ? null : scopeRefId(scope.changedSince, rootDir, key),
  };
  const created = used.key?.created ?? null;
  if (created === "corrupt") {
    warnings.push("history.json.key did not hold a valid key, so a new one replaced it; scopes recorded with a named ref before this run will read as a changed scope once");
  } else if (created === "missing" && recordsNamedRefs(rootDir)) {
    warnings.push(
      "history.json.key was missing, so a new one was created; scopes recorded with a named ref before this run will read as a changed scope once. Keep history.json.key together with history.json (cache both in CI), or scope by the default base, HEAD~N or a commit id, which need no key",
    );
  }
  return refs;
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

function buildBasis({ rootDir, toolVersion, graph, ci, options, observation, gitBasis }: HistorySnapshotInput, warnings: string[]): HistoryBasis {
  const { config, scope } = observation;
  const { coverage } = ci.health;
  const refs = scopeRefs(rootDir, scope, warnings);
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
    baseline: { hash: ci.baseline.path ? appliedBaselineHash(observation.baseline) : null, ignored: ci.baseline.ignoredFindings },
    git: gitBasis.shape,
    offHead: gitBasis.offHead,
    gitProblem: gitBasis.problem,
    scope: {
      gate: scope.gate,
      base: refs.base,
      changedSince: refs.changedSince,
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
 * Build a schema 2 history entry from a finished CI run, with any warnings the run earned. It stores
 * verdicts, health evidence, counts, hashed finding identities and the comparability basis. It never
 * stores finding messages, source text, config contents, ref names or commit ids.
 */
export function buildHistoryEntry(input: HistorySnapshotInput): { entry: FindingHistoryEntryV2; warnings: string[] } {
  const { graph, ci, observation } = input;
  const warnings: string[] = [];
  const analyzedFiles = graph.nodes.filter((node) => node.type === "file").map((node) => posixPath(node.id));
  const identities = buildIdentities(ci.check.findings, new Set(analyzedFiles));
  const scopeFiles: HistoryScopeFiles = {
    analyzed: hashedFiles(analyzedFiles),
    filtered: observation.scope.files ? hashedFiles(observation.scope.files) : null,
    ranges: rangeSignatures(observation.scope.ranges),
    contents: contentHashes(input.rootDir, identities.map((identity) => identity.file)),
  };
  const entry: FindingHistoryEntryV2 = {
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
    basis: buildBasis(input, warnings),
  };
  return { entry, warnings };
}
