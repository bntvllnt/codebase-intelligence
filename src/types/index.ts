export type AnalysisMode = "full-program" | "ast-only";
export type CallGraphPrecision = "type-resolved" | "syntax-only";

export interface ParsedFile {
  path: string;
  relativePath: string;
  loc: number;
  exports: ParsedExport[];
  symbols?: ParsedSymbol[];
  imports: ParsedImport[];
  callSites: CallSite[];
  churn: number;
  isTestFile: boolean;
  analysisMode?: AnalysisMode;
  testFile?: string;
}

export interface TypeParameterFact {
  name: string;
  constraint?: string;
  default?: string;
}

export interface ParameterTypeFact {
  name: string;
  type: string;
  optional: boolean;
  rest: boolean;
}

export interface SymbolTypeFacts {
  signature: string;
  parameters: ParameterTypeFact[];
  returnType?: string;
  typeParameters: TypeParameterFact[];
  consumes: string[];
  produces: string[];
  confidence: "resolved" | "syntax";
}

export type DuplicationMode = "strict" | "mild" | "weak";

export interface SymbolDuplicationFacts {
  tokenCount: number;
  tokens: Record<DuplicationMode, string[]>;
  hashes: Record<DuplicationMode, string>;
}

export interface ParsedExport {
  name: string;
  type: "function" | "class" | "variable" | "type" | "interface" | "enum";
  loc: number;
  isDefault: boolean;
  complexity: number;
  cognitiveComplexity?: number;
  isReExportedByStar?: boolean;
  typeFacts?: SymbolTypeFacts;
  duplication?: SymbolDuplicationFacts;
}

export interface ParsedSymbol extends ParsedExport {
  isExported: boolean;
}

export interface ParsedImport {
  from: string;
  resolvedFrom: string;
  symbols: string[];
  importedSymbols?: string[];
  isStarReExport?: boolean;
  isTypeOnly: boolean;
  /** True for a literal `import("...")` expression; absent for static imports and re-exports. */
  isDynamic?: boolean;
  /** Dynamic imports only: the module namespace escapes static analysis, so every export of the target counts as consumed. */
  consumesAllExports?: boolean;
}

export interface GraphNode {
  id: string;
  type: "file" | "function" | "class";
  path: string;
  label: string;
  loc: number;
  module: string;
  parentFile?: string;
  exports?: Array<Pick<ParsedExport, "name" | "type" | "loc" | "typeFacts">>;
}

export interface GraphEdge {
  source: string;
  target: string;
  symbols: string[];
  isTypeOnly: boolean;
  /** Set only when every import behind this edge is a dynamic `import()`; a static import of the same file clears it. */
  isDynamic?: boolean;
  weight: number;
}

export type CallConfidence = "type-resolved" | "text-inferred";

export interface CallSite {
  callerFile: string;
  callerSymbol: string;
  calleeFile: string;
  calleeSymbol: string;
  confidence: CallConfidence;
}

export interface CallEdge {
  source: string;
  target: string;
  callerSymbol: string;
  calleeSymbol: string;
  confidence: CallConfidence;
}

export interface SymbolNode {
  id: string;
  name: string;
  type: ParsedExport["type"];
  file: string;
  loc: number;
  isDefault: boolean;
  complexity: number;
  cognitiveComplexity?: number;
  isExported?: boolean;
  typeFacts?: SymbolTypeFacts;
  duplication?: SymbolDuplicationFacts;
}

export interface SymbolMetrics {
  symbolId: string;
  name: string;
  file: string;
  fanIn: number;
  fanOut: number;
  pageRank: number;
  betweenness: number;
}

export interface FileMetrics {
  pageRank: number;
  betweenness: number;
  fanIn: number;
  fanOut: number;
  coupling: number;
  tension: number;
  isBridge: boolean;
  churn: number;
  cyclomaticComplexity: number;
  cognitiveComplexity?: number;
  blastRadius: number;
  deadExports: string[];
  totalExports: number;
  isPackageEntrypoint: boolean;
  packageEntrypointReason: string;
  hasTests: boolean;
  testFile: string;
  isTestFile: boolean;
}

export interface ModuleMetrics {
  path: string;
  files: number;
  loc: number;
  exports: number;
  internalDeps: number;
  externalDeps: number;
  cohesion: number;
  escapeVelocity: number;
  dependsOn: string[];
  dependedBy: string[];
}

export interface TensionFile {
  file: string;
  tension: number;
  pulledBy: Array<{
    module: string;
    strength: number;
    symbols: string[];
  }>;
  recommendation: string;
}

export interface BridgeFile {
  file: string;
  betweenness: number;
  connects: string[];
  role: string;
}

export interface ExtractionCandidate {
  target: string;
  escapeVelocity: number;
  internalDeps: number;
  externalDeps: number;
  dependedByModules: number;
  recommendation: string;
}

export interface ShallowModule {
  module: string;
  files: number;
  exports: number;
  exportsPerFile: number;
  cohesion: number;
  locPerExport: number;
  evidence: string;
}

export interface DeepModule {
  module: string;
  files: number;
  exports: number;
  exportsPerFile: number;
  locPerExport: number;
  dependedByModules: number;
  evidence: string;
}

export type SeamScope = "file" | "module";

export interface SeamCandidate {
  target: string;
  scope: SeamScope;
  exposedSymbols: number;
  fanIn: number;
  dependentModules: number;
  evidence: string;
}

export type LocalityRiskKind = "ripple-zone" | "bridge-blast" | "concept-spread";

export interface LocalityRisk {
  file: string;
  kind: LocalityRiskKind;
  tension: number;
  blastRadius: number;
  isBridge: boolean;
  pulledByModuleCount: number;
  evidence: string;
}

export interface ForceAnalysis {
  moduleCohesion: Array<ModuleMetrics & { verdict: "COHESIVE" | "MODERATE" | "JUNK_DRAWER" | "LEAF" }>;
  tensionFiles: TensionFile[];
  bridgeFiles: BridgeFile[];
  extractionCandidates: ExtractionCandidate[];
  shallowModules: ShallowModule[];
  deepModules: DeepModule[];
  seamCandidates: SeamCandidate[];
  localityRisks: LocalityRisk[];
  summary: string;
}

export interface GroupMetrics {
  name: string;
  files: number;
  loc: number;
  importance: number;
  fanIn: number;
  fanOut: number;
  color: string;
}

export interface ProcessStep {
  step: number;
  file: string;
  symbol: string;
}

export interface ProcessFlow {
  name: string;
  entryPoint: { file: string; symbol: string };
  steps: ProcessStep[];
  depth: number;
  modulesTouched: string[];
}

export interface Cluster {
  id: string;
  name: string;
  files: string[];
  cohesion: number;
}

export interface CodebaseGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  callEdges: CallEdge[];
  symbolNodes: SymbolNode[];
  symbolMetrics: Map<string, SymbolMetrics>;
  fileMetrics: Map<string, FileMetrics>;
  moduleMetrics: Map<string, ModuleMetrics>;
  groups: GroupMetrics[];
  processes: ProcessFlow[];
  clusters: Cluster[];
  forceAnalysis: ForceAnalysis;
  stats: {
    totalFiles: number;
    totalFunctions: number;
    totalDependencies: number;
    circularDeps: string[][];
    analysisMode: AnalysisMode;
    callGraphPrecision: CallGraphPrecision;
    fullProgramFileLimit: number;
  };
}

// ── Config + Rules Engine ────────────────────────────────

export type Severity = "off" | "warn" | "error";
export type FindingSeverity = "warn" | "error";

export type RuleSetting =
  | Severity
  | 0
  | 1
  | 2
  | [Exclude<Severity, "off"> | 1 | 2, Record<string, unknown>];

export interface BoundaryZone {
  name: string;
  patterns: string[];
  autoDiscover?: boolean;
}

export interface BoundaryRule {
  from: string;
  allow?: string[];
  forbid?: string[];
}

export interface BoundariesConfig {
  preset?: "bulletproof" | "layered" | "hexagonal" | "feature-sliced";
  zones?: BoundaryZone[];
  rules?: BoundaryRule[];
}

export type BoundaryPreset = NonNullable<BoundariesConfig["preset"]>;

export interface BoundaryMatchedZone {
  name: string;
  patterns: string[];
  matchedFiles: string[];
  autoDiscover: boolean;
}

export interface BoundaryRuleSummary {
  from: string;
  allow?: string[];
  forbid?: string[];
}

export interface BoundaryViolation {
  id: string;
  kind: "forbidden-edge" | "disallowed-edge" | "risky-re-export-chain";
  ruleId: string;
  source: string;
  target: string;
  fromZone: string;
  toZone: string;
  symbols: string[];
  isTypeOnly: boolean;
  message: string;
  evidence: string[];
  actions: Array<{ command: string; reason: string }>;
}

export interface BoundariesResult {
  preset: BoundaryPreset | "custom" | "none";
  zones: BoundaryMatchedZone[];
  rules: BoundaryRuleSummary[];
  violations: BoundaryViolation[];
  summary: {
    zones: number;
    rules: number;
    checkedEdges: number;
    violations: number;
    unassignedFiles: number;
  };
  verdict: "pass" | "fail";
}

export type OutputFormat =
  | "text"
  | "json"
  | "sarif"
  | "markdown"
  | "annotations"
  | "pr-comment-github"
  | "pr-comment-gitlab"
  | "badge"
  | "codeclimate"
  | "compact";

export interface CacheFacts {
  cacheDir: string;
  legacyCacheDir: string;
  migrated: boolean;
  gitignoreUpdated: boolean;
  warnings: string[];
}

export interface CodebaseIntelligenceConfig {
  root?: string;
  include?: string[];
  exclude?: string[];
  entry?: string[];
  ignore?: {
    dependencies?: string[];
    unresolvedImports?: string[];
    exportsUsedInFile?: boolean;
  };
  rules?: Record<string, RuleSetting>;
  boundaries?: BoundariesConfig;
  thresholds?: { health?: { minScore?: number } };
  output?: { format?: OutputFormat; quiet?: boolean; summary?: boolean };
  baseline?: string;
  ci?: {
    gate?: "all" | "new-only";
    failOn?: FindingSeverity | "never";
    maxWarnings?: number;
    maxNew?: number;
    tolerance?: number;
    base?: string;
    minScore?: number;
    production?: boolean;
  };
}

export type ActionKind =
  | "remove-comment"
  | "inspect-boundary"
  | "inspect-file"
  | "inspect-symbol"
  | "run-check"
  | "review-finding"
  | "create-baseline";
export type FindingConfidence = "high" | "medium" | "low";

export interface FindingAction {
  kind: ActionKind;
  /** snake_case is intentional — this is an agent-facing wire field. */
  auto_fixable: boolean;
  range?: { start: number; end: number };
  command?: string;
  reason?: string;
}

export interface Finding {
  ruleId: string;
  severity: FindingSeverity;
  kind?: string;
  confidence?: FindingConfidence;
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  message: string;
  evidence?: string[];
  actions?: FindingAction[];
  fingerprint: string;
}

export type SuppressionDirective = "ci-ignore-file" | "ci-ignore-next-line" | "@expected-unused";
export type SuppressionStatus = "active" | "stale";

export interface CheckSuppression {
  directive: SuppressionDirective;
  status: SuppressionStatus;
  file: string;
  line: number;
  targetLine?: number;
  ruleIds: string[];
  matchesAllRules: boolean;
  suppressed: number;
  message: string;
}

export interface CheckSummary {
  error: number;
  warn: number;
  suppressed: number;
  staleSuppressions: number;
  rules: Record<string, number>;
}

export type Verdict = "pass" | "warn" | "fail";

export interface CheckResult {
  findings: Finding[];
  suppressions: CheckSuppression[];
  summary: CheckSummary;
  verdict: Verdict;
  configPath: string | null;
  baselineIgnored?: number;
}

export type CoverageSource = "istanbul" | "static-tests";

/** Scope facts a check run actually applied, observed after any fallback to a full check. */
export interface CheckScope {
  gate: "all" | "new-only";
  /** Base ref the new-only gate resolved to; null when the gate is "all" or no base was configured. */
  base: string | null;
  /** The `--changed-since` ref when it was the filter applied; null when `--diff-file` took precedence or none was given. */
  changedSince: string | null;
  diffFile: boolean;
  production: boolean;
  /** Requested scope filters that could not be applied, so the check covered the full scope instead. */
  fellBack: Array<"new-only" | "changed-since" | "diff-file">;
  /** Files kept by the applied new-only/diff filters; null when no file filter was applied. */
  files: string[] | null;
  /** Merged line ranges of the applied `--changed-since`/`--diff-file` filter per kept file; null when neither was applied. */
  ranges: Record<string, Array<{ start: number; end: number }>> | null;
}

export interface CheckObservation {
  config: CodebaseIntelligenceConfig;
  scope: CheckScope;
  /** The baseline fingerprints the check actually dropped findings against; empty when no baseline was given. */
  baseline: ReadonlySet<string>;
}

export type HistoryGitShape = "non-git" | "shallow" | "full";
export type HistoryCoverageBasis = "static" | "partial" | "measured";

/**
 * How a `--base` or `--changed-since` selector is kept in history. Nothing here is a ref name or a commit id:
 * - `default`: the tool's own default base, a public constant.
 * - `relative`: a HEAD-relative selector (`HEAD~1`, `HEAD^2`) in a normalized spelling. It names no branch, and
 *   it means the same thing whichever commit HEAD is on, so it is stored as is.
 * - `commit`: a literal commit id, as an unkeyed hash of the full id (a commit id cannot be guessed).
 * - `ref`: any other name (a branch, a tag), as a hash keyed by a secret that lives beside, never inside, the
 *   history file, so a copy of the history alone cannot be used to guess a branch name.
 * - `sha`: a commit id hashed with that key, as earlier versions wrote it. Read, never written.
 */
export type HistoryRefId =
  | { kind: "default" }
  | { kind: "relative"; form: string }
  | { kind: "commit" | "ref" | "sha"; hash: string };

/** Why the commits beyond HEAD could not be certified against the churn that was read. */
export type GitBasisProblem = "digest-failed" | "churn-failed" | "refs-changed";

/**
 * The git state a graph's churn was measured against, taken when the index is built and stored with it, so a
 * cached index is judged by the state that produced its scores and not by the state of the repository later.
 */
export interface GitBasis {
  shape: HistoryGitShape;
  /**
   * Digest of what the commits beyond HEAD add to churn (see `offHeadChurnDigest`). Null for a non-Git
   * directory, and when it could not be certified (then `problem` says why). Never a commit id or a path.
   */
  offHead: string | null;
  /** Set exactly when `offHead` is null in a Git directory. */
  problem: GitBasisProblem | null;
}

/** A finding identity that survives line movement: rule + posix file + message hash, counted per duplicate. */
export interface HistoryIdentity {
  ruleId: string;
  file: string;
  messageHash: string;
  /** True when the file was part of the analyzed graph, so a later run can tell "file gone" from "finding fixed". */
  analyzed: boolean;
  count: number;
}

export interface HistoryBasis {
  toolVersion: string;
  analysisMode: AnalysisMode;
  coverage: { source: CoverageSource; basis: HistoryCoverageBasis };
  /** Hashes of the effective settings that shape analysis, findings and gates (never file contents). */
  config: { analysis: string; rules: string };
  baseline: { hash: string | null; ignored: number };
  git: HistoryGitShape;
  /**
   * Digest of what the commits `git log --all` sees beyond HEAD add to churn, measured when the index that
   * produced the health score was built. Null for a non-Git directory and when it could not be certified (then
   * health comparability is unknown). Never a commit id, a path or a ref name.
   */
  offHead: string | null;
  /** Why `offHead` is null in a Git directory; null otherwise and in entries from before it was recorded. */
  gitProblem: GitBasisProblem | null;
  scope: {
    gate: "all" | "new-only";
    base: HistoryRefId | null;
    changedSince: HistoryRefId | null;
    diffFile: boolean;
    changedWorkspaces: boolean;
    production: boolean;
    fellBack: Array<"new-only" | "changed-since" | "diff-file">;
    /** Hash of the normalized per-file line ranges the check applied; null when no range filter ran. Never the patch itself. */
    ranges: string | null;
  };
  gates: {
    failOn: "error" | "warn" | "never";
    maxWarnings: number;
    minScore: number;
    maxNew: number | null;
    overrides: { minScore: number | null; maxNew: number | null; failOn: string | null };
  };
}

/** Which files the run covered, as hashes: every analyzed graph file, and the applied file filter if any. */
export interface HistoryScopeFiles {
  analyzed: string[];
  filtered: string[] | null;
  /**
   * Per-file hash of the line ranges applied to it; null when no range filter ran. Absent on entries
   * written before ranges were recorded, which compare as unknown when a run used ranges.
   */
  ranges?: Record<string, string> | null;
  /** Per-file content hash for files that carry findings, so a rename can be told from an unrelated add and delete. Never content. */
  contents?: Record<string, string>;
}

/** Legacy (schema-less) entry: written by `ci --history` before comparable snapshots existed. */
export interface FindingHistoryEntry {
  timestamp: string;
  verdict: Verdict;
  summary: CheckSummary;
  fingerprints: string[];
}

/** Schema 2 entry. `verdict` stays the check verdict for legacy readers. */
export interface FindingHistoryEntryV2 extends FindingHistoryEntry {
  schema: 2;
  overallVerdict: "pass" | "fail";
  healthVerdict: "pass" | "fail";
  checkVerdict: Verdict;
  gates: Array<{ name: string; verdict: Verdict }>;
  health: {
    score: number;
    minScore: number;
    scoreGap: number;
    coverage: { source: CoverageSource; measured: number; estimated: number; total: number };
  };
  identities: HistoryIdentity[];
  scopeFiles: HistoryScopeFiles;
  basis: HistoryBasis;
}

export type HistoryComparability = "comparable" | "not-comparable" | "unknown";

export interface HistoryMetricComparison {
  status: HistoryComparability;
  reasons: string[];
}

export interface HistoryVerdictChange {
  previous: string | null;
  current: string | null;
  /** Whether the metrics this verdict depends on are comparable between the two runs. */
  status: HistoryComparability;
  /** null when either side is missing from the entry (legacy), never a guess. */
  changed: boolean | null;
}

export interface HistoryIdentityBucket {
  total: number;
  items: Array<Pick<HistoryIdentity, "ruleId" | "file" | "count">>;
  truncated: boolean;
}

/** Findings whose file was renamed: the same rule and message in a file that disappeared and one that appeared with identical content. */
export interface HistoryMovedBucket {
  total: number;
  items: Array<{ ruleId: string; from: string; to: string; count: number }>;
  truncated: boolean;
}

export interface HistoryFingerprintBucket {
  total: number;
  items: string[];
  truncated: boolean;
}

export interface HistoryEntrySummary {
  timestamp: string;
  schema: 1 | 2;
  scope: string | null;
}

export interface HistoryComparison {
  latest: HistoryEntrySummary;
  previous: HistoryEntrySummary;
  metrics: {
    health: HistoryMetricComparison;
    findings: HistoryMetricComparison;
    gates: HistoryMetricComparison;
  };
  verdicts: {
    overall: HistoryVerdictChange;
    health: HistoryVerdictChange;
    check: HistoryVerdictChange;
  };
  health: { previous: number | null; current: number | null; delta: number | null };
  /**
   * Identity counts are null when either entry has no finding identities (legacy). `status` repeats
   * `metrics.findings.status`: unless it is `comparable`, the buckets are observations of two different
   * runs, not a trend.
   */
  findings: {
    status: HistoryComparability;
    added: HistoryIdentityBucket;
    persisting: { total: number };
    noLongerSeen: HistoryIdentityBucket;
    /** In the previous run but absent now because the latest run did not cover the file. Never a fix. */
    outOfScope: HistoryIdentityBucket;
    /** In the latest run but not the previous one because the previous run did not cover a file that already existed. Never a new finding. */
    newlyInScope: HistoryIdentityBucket;
    /** Renamed files only: a disappeared and an appeared file share one content hash, so their findings moved rather than changed. */
    moved: HistoryMovedBucket;
  } | null;
  /** Raw fingerprint differences. They include line numbers, so they are observations, not resolutions. */
  observations: {
    newlySeenFingerprints: HistoryFingerprintBucket;
    noLongerSeenFingerprints: HistoryFingerprintBucket;
  };
}

export interface FindingHistoryResult {
  path: string;
  entries: Array<FindingHistoryEntry | FindingHistoryEntryV2>;
  /**
   * Raw difference between the fingerprint counts of the last two entries, kept as it always was for
   * compatibility. It says nothing about whether the runs are comparable: read `comparison` for that.
   */
  trend: {
    previous?: number;
    current?: number;
    delta?: number;
  };
  summary: string;
  /** Latest entry against the one before it; null until two usable entries exist. */
  comparison: HistoryComparison | null;
  warnings: string[];
}
