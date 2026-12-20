# Data Model

Core graph types are defined in `src/types/index.ts`. Feature result envelopes live beside their analyzer modules.

## Parser Output

```typescript
ParsedFile {
  path: string            // Absolute filesystem path
  relativePath: string    // Relative to root (used as graph node ID)
  loc: number             // Lines of code
  exports: ParsedExport[] // Named exports
  symbols?: ParsedSymbol[] // Exported and local symbols with type facts
  imports: ParsedImport[] // Relative imports (external skipped)
  churn: number           // Git commit count (0 if non-git)
  isTestFile: boolean     // Matches *.test.ts / *.spec.ts / __tests__/
  testFile?: string       // Path to matching test file (for source files)
}

ParsedExport {
  name: string            // Export name ("default" for default exports)
  type: "function" | "class" | "variable" | "type" | "interface" | "enum"
  loc: number             // Lines of code for this export
  isDefault: boolean
  complexity: number      // Cyclomatic complexity (branch count, min 1)
  cognitiveComplexity?: number // Nesting-aware cognitive complexity
  isReExportedByStar?: boolean // Resolved through an export * declaration
  typeFacts?: SymbolTypeFacts
  duplication?: SymbolDuplicationFacts
}

ParsedSymbol extends ParsedExport {
  isExported: boolean     // false for local class methods / helper symbols
}

SymbolTypeFacts {
  signature: string       // Compact display signature
  parameters: Array<{ name: string, type: string, optional: boolean, rest: boolean }>
  returnType?: string
  typeParameters: Array<{ name: string, constraint?: string, default?: string }>
  consumes: string[]      // Type names referenced by parameters or by the declaration
  produces: string[]      // Shape/type names returned or declared
  confidence: "resolved" | "syntax"
}

SymbolDuplicationFacts {
  tokenCount: number
  tokens: Record<"strict" | "mild" | "weak", string[]> // Function-body token streams
  hashes: Record<"strict" | "mild" | "weak", string>  // Deterministic family grouping keys
}

ParsedImport {
  from: string            // Raw import path
  resolvedFrom: string    // Resolved relative path (after .js->.ts mapping)
  symbols: string[]       // Display labels for graph edges
  importedSymbols?: string[] // Original names in the source module
  isStarReExport?: boolean // export * from "…"
  isTypeOnly: boolean     // import type { X }
  isDynamic?: boolean     // Literal import("…"); absent for static imports and re-exports
  consumesAllExports?: boolean // Dynamic only: the module namespace escapes analysis, so every export of the target counts as consumed
}
```

## Graph Structure

```typescript
GraphNode {
  id: string              // = relativePath for files, parentFile+name for functions
  type: "file" | "function" | "class"
  path: string            // Display path
  label: string           // File basename or function name
  loc: number
  module: string          // Top-level directory (e.g., "src/parser/")
  parentFile?: string     // For function nodes: which file owns this
  exports?: Array<Pick<ParsedExport, "name" | "type" | "loc" | "typeFacts">> // For file nodes
}

GraphEdge {
  source: string          // Importer file ID
  target: string          // Imported file ID
  symbols: string[]       // What's imported
  isTypeOnly: boolean     // Type-only import (no runtime dep)
  isDynamic?: boolean     // Set only when every import behind the edge is a dynamic import(); a static import of the same file clears it
  weight: number          // Edge weight (default 1)
}

SymbolNode {
  id: string              // file::symbol
  name: string
  type: ParsedExport["type"]
  file: string
  loc: number
  isDefault: boolean
  complexity: number
  cognitiveComplexity?: number
  isExported?: boolean
  typeFacts?: SymbolTypeFacts
  duplication?: SymbolDuplicationFacts
}
```

## Computed Metrics

```typescript
FileMetrics {
  // Structural (from graph analysis)
  pageRank: number
  betweenness: number
  fanIn: number
  fanOut: number
  coupling: number        // fanOut / (max(fanIn, 1) + fanOut)
  tension: number         // Entropy of multi-module pulls
  isBridge: boolean       // betweenness > 0.1

  // Behavioral (from git + filesystem)
  churn: number           // Git commit count
  hasTests: boolean       // Test file exists
  testFile: string        // Path to test file ("" if none)

  // Quality (from AST + graph analysis)
  cyclomaticComplexity: number  // Average for local exported functions, or 1 when there are none
  cognitiveComplexity?: number  // Avg nesting-aware complexity of symbols
  blastRadius: number           // Transitive dependent count
  deadExports: string[]         // Unused export names
  totalExports: number          // Named export count used as dead-export denominator
  isPackageEntrypoint: boolean  // package.json exports/main/types/bin point here
  packageEntrypointReason: string // package.json field/path evidence
  isTestFile: boolean           // Whether this file is a test file
}

ModuleMetrics {
  path: string
  files: number
  loc: number
  exports: number
  internalDeps: number
  externalDeps: number
  cohesion: number        // internalDeps / totalDeps
  escapeVelocity: number  // Extraction readiness
  dependsOn: string[]     // Module paths this imports from
  dependedBy: string[]    // Module paths that import this
}
```

## CodebaseGraph (Top-Level)

```typescript
CodebaseGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  callEdges: CallEdge[]
  symbolNodes: SymbolNode[]
  symbolMetrics: Map<string, SymbolMetrics>
  fileMetrics: Map<string, FileMetrics>
  moduleMetrics: Map<string, ModuleMetrics>
  forceAnalysis: ForceAnalysis
  stats: {
    totalFiles: number
    totalFunctions: number  // Function export entries, including re-exports
    totalDependencies: number
    circularDeps: string[][]  // Each cycle = array of file paths
    analysisMode: "full-program" | "ast-only"
    callGraphPrecision: "type-resolved" | "syntax-only"
    fullProgramFileLimit: number
  }
}
```

## CLI Cache Facts

Analysis commands with `--json` and `init --json` include this top-level `cache`
object. Paths are absolute.

```typescript
CacheFacts {
  cacheDir: string          // Canonical .codebase-intelligence/ directory
  legacyCacheDir: string    // Legacy .code-visualizer/ directory
  migrated: boolean         // true when legacy-only cache moved this run
  gitignoreUpdated: boolean // true when init --gitignore wrote/updated .gitignore
  warnings: string[]        // Non-fatal legacy/cache state warnings
}
```

## Codebase Map Result

`map --json`, MCP `get_codebase_map`, `get_scope_graph`, and `get_context_pack`
return deterministic graph/context data with stable evidence IDs.

```typescript
CodebaseMapResult {
  overview: {
    focus?: string
    scope?: string
    depth: number
    contextBudget: number
    totalNodes: number
    totalEdges: number
    totalEvidence: number
  }
  focus?: CodebaseMapNode
  nodes: CodebaseMapNode[]
  edges: CodebaseMapEdge[]
  evidence: CodebaseMapEvidence[]
  contextPack: CodebaseContextPack
  summary: string
}

CodebaseMapNode {
  id: string
  kind: "file" | "symbol" | "test" | "scope"
  label: string
  file?: string
  symbol?: string
  type?: string
  loc?: number
  module?: string
  score: number
  evidenceIds: string[]
}

CodebaseMapEdge {
  id: string                 // edge-<stable hash>
  kind: "calls" | "contains" | "imports" | "tests"
  from: string
  to: string
  label: string
  weight: number
  evidenceIds: string[]
}

CodebaseMapEvidence {
  id: string                 // evidence-<stable hash>
  kind: "focus" | "metric" | "call" | "contains" | "import" | "test" | "scope"
  summary: string
  file?: string
  symbol?: string
}

CodebaseContextPack {
  tokenBudget: number
  tokenEstimate: number
  rankedFiles: Array<{ path: string; rank: number; reason: string; tokenEstimate: number; evidenceIds: string[] }>
  rankedSymbols: Array<{ file: string; symbol: string; rank: number; reason: string; tokenEstimate: number; evidenceIds: string[] }>
  tests: Array<{ path: string; covers: string; rank: number; reason: string; tokenEstimate: number; evidenceIds: string[] }>
  evidenceIds: string[]
  nextCommands: string[]
}
```

## Content Drift Result

`drift --json` and MCP `detect_content_drift` return deterministic, report-only drift findings. The command never fails CI by itself; a baseline/gate must be configured before drift can become enforcement.

```typescript
ContentDriftResult {
  mode: "report-only"
  baseline: {
    status: "not-configured"
    requiredForGate: true
    reason: string
  }
  focus?: string
  scope?: string
  minScore: number
  totalFindings: number
  findings: ContentDriftFinding[]
  evidence: ContentDriftEvidence[]
  summary: string
}

ContentDriftFinding {
  id: string
  kind: "name-drift" | "scope-drift" | "mixed-responsibility" | "hidden-side-effect" | "shape-drift" | "orphan-scope" | "misplaced-test"
  severity: "low" | "medium" | "high"
  score: number
  file: string
  scope: string
  title: string
  recommendation: string
  declaredIntent: {
    path: string
    fileName: string
    scope: string
    tokens: string[]
    exports: string[]
  }
  actualBehavior: {
    tokens: string[]
    imports: string[]
    calls: string[]
    types: string[]
    sideEffects: string[]
    tests: string[]
  }
  evidenceIds: string[]
  evidence: string[]
  actions: Array<{ kind: string; command: string; description: string }>
}

ContentDriftEvidence {
  id: string
  kind: "name" | "scope" | "imports" | "calls" | "types" | "tests" | "metric"
  summary: string
  file?: string
  symbol?: string
}
```

## Health Result

`health --json` and MCP `get_health_score` return a deterministic health envelope. CLI `health --min-score <n>` exits `1` when `score < minScore`.

```typescript
HealthResult {
  score: number
  minScore: number
  verdict: "pass" | "fail"
  summary: string
  components: {
    maintainability: number
    complexity: number
    churn: number
    coupling: number
    coverage: number
    blastRadius: number
  }
  coverage: {
    source: "istanbul" | "static-tests"
    coveredFiles: number
    totalFiles: number
    warning?: string
  }
  files: HealthFileResult[]
  hotspots: HealthFileResult[]
  actions: Array<{ command: string; reason: string }>
}

HealthFileResult {
  file: string
  loc: number
  maintainabilityIndex: number
  crapScore: number
  riskScore: number
  coverage: number
  coverageSource: "istanbul" | "static-tests"
  metrics: {
    complexity: number
    churn: number
    coupling: number
    blastRadius: number
    fanIn: number
    fanOut: number
    hasTests: boolean
  }
  evidence: string[]
}
```

## Boundaries Result

`boundaries --json` and MCP `check_boundaries` return deterministic architecture-boundary findings. CLI `boundaries` exits `1` when violations exist.

```typescript
BoundariesResult {
  preset: "custom" | "none" | "bulletproof" | "layered" | "hexagonal" | "feature-sliced"
  zones: Array<{
    name: string
    patterns: string[]
    matchedFiles: string[]
  }>
  rules: Array<{
    from: string
    allow?: string[]
    forbid?: string[]
  }>
  violations: BoundaryViolation[]
  summary: {
    checkedEdges: number
    violations: number
    unassignedFiles: number
  }
  verdict: "pass" | "fail"
}

BoundaryViolation {
  id: string
  kind: "forbidden-edge" | "disallowed-edge" | "risky-re-export-chain"
  ruleId: string
  source: string
  target: string
  fromZone: string
  toZone: string
  symbols: string[]
  isTypeOnly: boolean
  message: string
  evidence: string[]
  actions: Array<{ command: string; reason: string }>
}
```

## Highways Result

`highways --json` and MCP `analyze_highways` return deterministic route-convergence opportunities.

```typescript
HighwaysResult {
  totalRoutes: number
  totalSinks: number
  totalOpportunities: number
  operation?: string
  shape?: string
  minRoutes: number
  opportunities: HighwayOpportunity[]
  trace?: {
    id: string
    found: boolean
    opportunity?: HighwayOpportunity
  }
  summary: string
}

HighwayOpportunity {
  id: string                         // hwy-<kind>-<stable hash>
  kind: "bypass" | "cowpath" | "synthesis"
  operation: string
  shape?: string
  sink: HighwayStep
  canonicalNode: HighwayStep         // proposed=true for synthesis findings
  routes: HighwayRoute[]             // all routes reaching the sink
  bypassRoutes: HighwayRoute[]       // routes missing canonicalNode
  duplicatedCallees?: HighwayStep[]  // cowpath overlap with canonical node callees
  proposal?: {
    name: string
    file: string
    signature: string
    skeleton: string
    reroutePlan: Array<{
      entryPoint: string
      replaceSteps: string[]
      call: string
    }>
    cycleSafety: {
      safe: boolean
      checkedEdges: string[]
      reason: string
    }
  }
  evidence: string[]
  blastRadius: number
  recommendation: string
  contextPack: {
    summary: string
    affectedRoutes: string[]
    evidence: string[]
    blastRadius: number
    proposedCanonicalNode: HighwayStep
    nextSafeCommand: string
  }
}

HighwayRoute {
  id: string
  operation: string
  shape?: string
  entryPoint: HighwayStep
  sink: HighwayStep
  steps: HighwayStep[]
  includesCanonical: boolean
  confidence: "type-resolved" | "text-inferred"
}

HighwayStep {
  id: string
  file: string
  symbol: string
  proposed?: boolean
}
```

## Check Findings

`check --json` and MCP `check` return deterministic findings plus a suppression
ledger. `kind`, `confidence`, and `evidence` are additive fields for rules that
can explain cleanup confidence.

```typescript
Finding {
  ruleId: string
  severity: "warn" | "error"
  kind?: string
  confidence?: "high" | "medium" | "low"
  file: string
  line: number
  column: number
  endLine?: number
  endColumn?: number
  message: string
  evidence?: string[]
  actions?: FindingAction[]
  fingerprint: string
}

FindingAction {
  kind: "remove-comment" | "inspect-boundary" | "inspect-file" | "inspect-symbol" | "run-check" | "review-finding" | "create-baseline"
  auto_fixable: boolean
  range?: { start: number; end: number }
  command?: string
  reason?: string
}

CheckSuppression {
  directive: "ci-ignore-file" | "ci-ignore-next-line" | "@expected-unused"
  status: "active" | "stale"
  file: string
  line: number
  targetLine?: number
  ruleIds: string[]
  matchesAllRules: boolean
  suppressed: number
  message: string
}

CheckSummary {
  error: number
  warn: number
  suppressed: number
  staleSuppressions: number
  rules: Record<string, number>
}

CheckResult {
  findings: Finding[]
  suppressions: CheckSuppression[]
  summary: CheckSummary
  verdict: "pass" | "warn" | "fail"
  configPath: string | null
  baselineIgnored?: number   // set only when a baseline was applied: findings it dropped
}
```

## CI Result

`ci --json` wraps the rules gate with PR-friendly metadata. `verdict` is `fail` when any entry in `gates` is `fail`, otherwise `pass`; `exitCode` follows it. `check.verdict` is the check gate's own verdict and can be `warn` while `verdict` is `fail`.

```typescript
CiResult {
  verdict: "pass" | "fail"
  exitCode: 0 | 1
  base: string
  newOnly: boolean
  summary: string
  gates: Array<{ name: string; verdict: "pass" | "warn" | "fail"; summary: string }>
  check: CheckResult
  health: HealthResult
  changes: ChangesResult
  workspaces?: WorkspacesResult
  baseline: { path?: string; ignoredFindings: number }
}
```

## History Snapshots

Types live in `src/types/index.ts`. `.codebase-intelligence/history.json` is a JSON array of entries. `ci --history` appends schema 2 entries; entries without `schema` are legacy and are never rewritten.

```typescript
interface FindingHistoryEntry {            // legacy shape, also the base of schema 2
  timestamp: string;
  verdict: Verdict;                        // the check verdict
  summary: CheckSummary;
  fingerprints: string[];                  // include line numbers
}

interface FindingHistoryEntryV2 extends FindingHistoryEntry {
  schema: 2;
  overallVerdict: "pass" | "fail";
  healthVerdict: "pass" | "fail";
  checkVerdict: Verdict;
  gates: Array<{ name: string; verdict: Verdict }>;
  health: { score: number; minScore: number; scoreGap: number;
            coverage: { source: CoverageSource; measured: number; estimated: number; total: number } };
  identities: HistoryIdentity[];           // { ruleId, file (posix), messageHash, analyzed, count }
  scopeFiles: HistoryScopeFiles;           // file hashes, plus line-range and content hashes (below)
  basis: HistoryBasis;                     // tool version, analysis mode, coverage, config hashes, baseline, git shape, off-HEAD churn digest and its problem, scope, gates
}

interface HistoryScopeFiles {
  analyzed: string[];                      // 10-hex hashes of the analyzed files
  filtered: string[] | null;               // files the new-only/diff filter kept; null when unfiltered
  ranges?: Record<string, string> | null;  // file hash -> hash of the normalized line ranges evaluated; null without a range filter
  contents?: Record<string, string>;       // file hash -> content hash, only for files with findings (rename evidence); never content
}

type HistoryRefId =                        // a ref name is never stored
  | { kind: "default" }                    // the default `--base` (origin/main)
  | { kind: "relative"; form: string }     // HEAD-relative selector, one spelling each: "HEAD", "HEAD~1", "HEAD^2", "HEAD~2^1"
  | { kind: "commit"; hash: string }       // first 12 hex of SHA-256 of the full commit id; abbreviations equal the full id
  | { kind: "ref"; hash: string }          // first 12 hex of HMAC-SHA-256 of a named ref under `history.json.key`
  | { kind: "sha"; hash: string };         // read only: a keyed commit id written by an earlier version (never equal to "commit")

type GitBasisProblem = "digest-failed" | "churn-failed" | "refs-changed";

interface GitBasis {                       // the git state a graph's churn was measured against; stored with the index and with each entry
  shape: "non-git" | "shallow" | "full";
  offHead: string | null;                  // "v1:" + 16 hex over the per-file TypeScript churn the commits beyond HEAD add (the log churn reads, restricted by `--not HEAD`); null when not a Git repository or not certified
  problem: GitBasisProblem | null;        // why offHead is null in a Git repository: the digest log failed, churn could not be read, or git changed between the digest and the churn read
}
```

`HistoryBasis.scope` records `base` and `changedSince` as `HistoryRefId | null`, `diffFile` as a boolean, `fellBack`, and `ranges` (a hash of the normalized per-file line ranges applied, or null). Only `ref` needs the key: its `hash` is HMAC-SHA-256 under a random key kept in `.codebase-intelligence/history.json.key`, never in the history file; `default`, `relative` and `commit` identities are self-contained. Two `HistoryRefId` values are the same scope only when every field is equal (kind and full hash or form); `history` output shortens a hash to 8 hex for display only. A relative selector is stored as a normalized form, so `HEAD^`, `HEAD~` and `@~1` are all `HEAD~1`, and `--base HEAD~1` is the same scope as the commits move. `HistoryBasis.git`, `offHead` and `gitProblem` are the fields of `GitBasis` (`shape`, `offHead`, `problem`); an entry from before `offHead` was recorded, or one that stored the earlier `gitRefs` buckets, reads back with `offHead: null` and compares as `unknown` for health. `HistoryBasis.baseline.hash` is the hash of the baseline set `ci` applied (`CheckObservation.baseline`, every fingerprint the file lists, sorted, deduplicated, serialized as JSON), or null without a baseline. Plaintext refs written by an earlier version are read as a hash of the name (`ref`) and never equal a current identity.

`HistoryComparison` (from `history --json`) holds `latest`/`previous` summaries, per-metric `HistoryMetricComparison` (`status`: `comparable | not-comparable | unknown`, `reasons[]`) for `health`, `findings` and `gates`, `verdicts` (overall, health, check, each with `previous`, `current`, `changed`, `status`), the `health` score `delta` (null unless comparable), `findings` (`status`, the same value as `metrics.findings.status`, then `added`, `persisting`, `noLongerSeen`, `outOfScope`, `newlyInScope`, `moved`; null when an entry has no identities), and fingerprint `observations`. When `findings.status` is not `comparable` the buckets are observations of two different runs, not a trend. `moved` is `{ total, items: [{ ruleId, from, to, count }], truncated }`. `FindingHistoryResult.trend.delta` is the raw difference in fingerprint counts between the last two entries and says nothing about comparability.

`CheckScope` and `CheckObservation` are the facts a check run applied (including fallbacks to a full check, for `--changed-since` and `--diff-file` the normalized line `ranges` per file, and `baseline`, the set of baseline fingerprints actually applied). `runCi` passes them to an optional `observe` callback; they are not part of `CiResult`.

## Doctor Result

```typescript
DoctorResult {
  status: "pass" | "warn" | "fail"
  profile: "local" | "ci" | "agent" | "mcp"
  agent: "codex" | "claude" | "cursor" | "generic"
  root: string
  checks: Array<{
    id: string
    level: "pass" | "warn" | "fail"
    title: string
    evidence: string[]
    fix?: string
    docs?: string
  }>
  summary: string
}
```

## Ownership / Architecture / Editor / Workspace Outputs

```typescript
OwnershipResult {
  groupBy: "owner" | "package" | "directory"
  summary: string
  files: Array<{ file: string; owner: string; package: string; directory: string; churn: number; riskScore: number; busFactor: number; hasTests: boolean; coverageGap: boolean; evidence: string[] }>
  groups: Array<{ key: string; files: number; owners: string[]; busFactor: number; riskScore: number; churn: number; coverageGaps: number; evidence: string[] }>
  hotspots: Array<{ key: string; files: number; owners: string[]; busFactor: number; riskScore: number; churn: number; coverageGaps: number; evidence: string[] }>
}

ArchitectureRecommendationsResult {
  recommendations: Array<{
    id: string
    kind: "extract-module" | "reduce-tension" | "add-seam" | "improve-locality"
    title: string
    effort: "small" | "medium" | "large"
    score: number
    affectedFiles: string[]
    evidence: string[]
    contextPack: { files: string[]; symbols: string[]; commands: string[] }
  }>
  summary: string
}

LspSnapshot {
  diagnostics: Array<{ file: string; range: object; severity: "warning" | "information"; code: string; message: string }>
  hovers: Array<{ file: string; symbol?: string; markdown: string }>
  summary: string
}

WorkspacesResult {
  base: string
  changedOnly: boolean
  workspaces: Array<{ name: string; path: string; files: number; changed: boolean; cycles: string[][]; evidence: string[] }>
  crossPackageCycles: string[][]
  summary: string
}
```
