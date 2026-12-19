# Architecture

## Pipeline

```
CLI (commander)
  |
  v
Parser (TS Compiler API)
  | extracts: files, exports, symbols, type facts, duplicate tokens, imports, LOC, cyclomatic/cognitive complexity, churn, test mapping
  v
Graph Builder (graphology)
  | creates: nodes (file + function), edges (imports with symbols/weights)
  | detects: circular dependencies (iterative DFS)
  v
Analyzer
  | computes: PageRank, betweenness, coupling, tension, cohesion
  | computes: churn, cyclomatic/cognitive complexity, blast radius, dead exports, test coverage
  | produces: ForceAnalysis (tension files, bridges, extraction candidates)
  v
Core (shared computation)
  | result builders used by MCP, CLI, and operation descriptors
  |\
  | \-> Operation Registry
  |     typed descriptors, input schemas, CLI/MCP adapters, result wrappers, text formatters
  v
MCP (stdio)                    CLI (terminal/CI)
  | 29 tools, 2 prompts,        | 35 commands with text + JSON
  | 3 resources for LLMs        | output for humans and CI
```

## Module Map

```
src/
  types/index.ts       <- ALL interfaces (single source of truth)
  parser/index.ts      <- Parse orchestration; one module per fact (extract-imports, extract-exports, call-sites, git-churn, test-matching, ...)
  parser/type-facts.ts <- Type signatures, parameters, consumed/produced shape facts
  parser/duplication.ts <- Function-body clone token extraction
  parser/symbols.ts    <- Symbol inventory + symbol complexity
  graph/index.ts       <- Graph build orchestration (file-graph, call-graph, cycles)
  analyzer/index.ts    <- Metric orchestration (centrality, file-metrics, modules, forces, entrypoints, symbol-metrics)
  graph-loader/index.ts <- Shared parse/build/analyze/cache pipeline + progress events
  core/                <- Shared result computation (MCP + CLI), one module per result
  operations/index.ts  <- Operation registry: all 26 descriptors by name, CLI command and MCP tool
  operations/*-ops.ts  <- Descriptor groups (file, symbol, structure, quality, project) + input schemas
  operations/*-format.ts <- Result-object text formatters per group
  operations/run.ts    <- parseOperationInput / runOperation, independent of the registry
  duplication/index.ts <- Duplicate family detection + trace evidence
  config/index.ts      <- Config discovery + zod validation
  rules/               <- Rules engine (engine, registry), check (filters, verdict), formats (text, CI/SARIF), rules
  map/index.ts         <- Focused codebase maps + token-bounded context packs
  drift/               <- Content drift scoring, profiles, findings, tokens, and stable evidence
  health/              <- Health score, maintainability, CRAP, coverage lookup, and risk scoring
  boundaries/          <- Architecture zones, allow/forbid edge rules, and violation evidence
  highways/index.ts    <- Repeated route convergence + bypass/cowpath/synthesis evidence
  ci/index.ts          <- First-class PR gate wrapper around check, changes, health, formats, baselines, history
  doctor/index.ts      <- Read-only setup auditor with fix commands and docs links
  ownership/index.ts   <- CODEOWNERS/git ownership, bus-factor, package/directory grouping
  recommendations/     <- Extraction, seam, tension, and locality recommendations with context packs
  lsp/index.ts         <- Advisory diagnostics/hover snapshot plus minimal stdio LSP server
  workspaces/index.ts  <- Package/workspace scope and changed-workspace detection
  watch/index.ts       <- Local watch readiness and debounced change events
  migration/index.ts   <- Config migration dry-run/write support
  hooks/index.ts       <- Local hook planning/install for the same CI gate
  history/index.ts     <- Local finding history under .codebase-intelligence/
  explain/index.ts     <- Rule explanation surface
  mcp/index.ts         <- MCP server: 29 tools (26 operation tools, 2 map views, check), prompts, resources
  mcp/hints.ts         <- Operation-keyed next-step hints for MCP tool responses
  impact/index.ts      <- Symbol-level impact analysis + rename planning
  search/index.ts      <- BM25 search engine
  process/index.ts     <- Entry point detection + call chain tracing
  community/index.ts   <- Louvain clustering
  persistence/index.ts <- Graph export/import to .codebase-intelligence/
  persistence/index-dir.ts <- Canonical cache path + legacy .code-visualizer/ migration
  persistence/cache-key.ts <- Cache signature from HEAD, worktree content, CLI version, parser settings
  install/index.ts     <- Agent adoption: managed-block engine + per-agent file targets + skill
  cli.ts               <- Bin entry: runMain(process)
  cli/main.ts          <- Composition root: process environment, real servers, CLI_COMMANDS
  cli/program.ts       <- Commander program over an explicit command list; Effect failures -> exit codes
  cli/commands/        <- Command registrars by topic; commands/index.ts holds CLI_COMMANDS in --help order
  cli/runtime.ts       <- CliEnvironment / CliRuntime and the Effect action runner
```

## Data Flow

```
loadCodebaseGraph(rootDir)
  -> cached CodebaseGraph when cache key matches
  -> otherwise emits progress events through parse/build/analyze/cache

parseCodebase(rootDir)
  -> ParsedFile[] (with churn, complexity, test mapping, symbol type facts, duplicate token facts)

buildGraph(parsedFiles)
  -> BuiltGraph { graph: Graph, nodes: GraphNode[], edges: GraphEdge[] }

analyzeGraph(builtGraph, parsedFiles)
  -> CodebaseGraph {
       nodes, edges, symbolNodes, callEdges, symbolMetrics,
       fileMetrics, moduleMetrics, forceAnalysis, stats,
       groups, processes, clusters
     }

startMcpServer(session: ProjectSession { graph, root, indexedHead })
  -> stdio MCP server with 29 tools, 2 prompts, 3 resources

runOperation(operation, codebaseGraph, input, context)
  -> { ok: true, data } | { ok: false, error, data? }
```

## Key Design Decisions

- **Dual interface**: MCP stdio for LLM agents, CLI subcommands for humans/CI. Both consume `src/core/`.
- **Operation registry foundation**: Analysis operations now have typed descriptors in `src/operations/` with operation names, CLI command names, MCP tool names, input schemas, discriminated run results, and result-object text formatters. MCP tool registration and CLI command execution consume those descriptors; CLI JSON remains raw result data plus cache facts.
- **Type/Shape facts**: Full-program parsing stores compact parameter/return/type-parameter facts on parsed symbols. `file`, `symbol`, and `search` JSON expose those facts additively; search indexes consumed/produced shape tokens so agents can ask which symbols touch a shape without a new command.
- **Duplication families**: Parser stores deterministic function-body token streams on symbols. `duplicates` / `find_duplicates` groups symbols into strict, renamed, and near-miss clone families, with optional trace evidence for AI agents before refactors.
- **Dead-code gates**: `check` can opt into unused-file, unused-type, unused-member, and dependency hygiene rules. These rules use graph metrics plus local TypeScript AST facts and emit confidence/evidence in JSON and SARIF; dependency hygiene is scoped to the nearest package/workspace manifest.
- **Suppression hygiene**: `check` reports active and stale `ci-ignore-*` / `@expected-unused` suppressions, emits stale suppression findings via `no-stale-suppressions`, and treats `@public` exported type declarations as intentional public API while `@internal` stays checkable.
- **Highways H1/H2**: `highways` / `analyze_highways` enumerates entry-to-sink call routes, groups repeated routes by operation/shape/sink, detects bypasses and cowpaths around an existing canonical node, and with `--propose` synthesizes a read-only proposed highway with name, file, signature, skeleton, reroute plan, cycle safety, evidence, blast radius, recommendations, and a context pack for agents.
- **Codebase map context packs**: `map` / `get_codebase_map` builds deterministic file/symbol/test/scope graphs with stable evidence IDs. `get_scope_graph` and `get_context_pack` are MCP-only filtered views derived from the same result, so agents get compact context without a second analyzer path.
- **Content drift**: `drift` / `detect_content_drift` compares path/name/export intent with import/call/type/side-effect/test behavior. Findings are deterministic, evidence-backed, report-only, and baseline-gated before any future CI enforcement.
- **Health score**: `health` / `get_health_score` computes one gateable score plus per-file maintainability, CRAP, coverage, and risk evidence. `hotspots --metric risk` uses the same file-risk formula.
- **Architecture boundaries**: `boundaries` / `check_boundaries` evaluates graph import edges against preset or custom zones and directed allow/forbid rules. The `no-boundary-violations` check rule reuses the same analyzer so CLI, MCP, and CI emit one stable finding shape.
- **CI + agent ergonomics**: `ci` wraps `check`, `changes`, and health into one PR-friendly contract with SARIF, annotations, PR markdown, compact summaries, baseline filtering, production filtering, and local finding history. `doctor` is read-only and emits exact fix commands for local, CI, MCP, and agent setup.
- **Depth + ecosystem surfaces**: `hotspots`/`file`/`health` expose cognitive complexity alongside cyclomatic complexity. `owners`, `architecture`, `lsp`, `workspaces`, `watch`, `migrate-config`, `hooks`, `history`, and `explain` are read-only/advisory surfaces for 2.5.0 ergonomics and hardening.
- **Shared graph-load pipeline**: CLI commands and MCP stdio startup both use `src/graph-loader/` for path checks, legacy cache migration, cache reuse, parse/build/analyze, optional persistence, and stderr progress events.
- **graphology**: In-memory graph with O(1) neighbor lookup. PageRank and betweenness computed via graphology-metrics.
- **Batch git churn**: Single `git log --all --name-only` call, parsed for all files. Avoids O(n) subprocess spawning.
- **Monorepo import resolution**: Root `tsconfig.json` path aliases and local `package.json` package names resolve to source files before graph construction.
- **Large repo fallback**: Above 1500 TypeScript files, the parser uses AST-only extraction to keep file/import/export analysis available without TypeScript program OOM.
- **Dead export detection**: Cross-references parsed exports against edge symbol lists. May miss `import *` or re-exports (known limitation).
- **Graceful degradation**: Non-git dirs get churn=0, no-test codebases get coverage=false. Never crashes.
- **Built-in scanner excludes**: Generated indexes, build outputs, coverage, framework caches, and agent worktrees are skipped before TypeScript program creation.
- **Graph persistence**: CLI commands always cache the graph index to `.codebase-intelligence/`. A legacy `.code-visualizer/` cache is migrated when canonical cache is absent. Cache reuse requires matching HEAD, dirty/untracked file-content fingerprint, CLI version, and parser cache settings. MCP mode (`codebase-intelligence <path>`) requires `--index` to persist the cache.

## Adding a New Metric

Vertical slice through all layers:

1. **types/index.ts** — Add field to `FileMetrics`, `ParsedFile` / `ParsedExport`, or `SymbolTypeFacts` if extracted at parse time
2. **parser/index.ts / parser/type-facts.ts / parser/symbols.ts** — Extract raw data from AST or external source (git, filesystem)
3. **analyzer/index.ts** — Compute derived metric, store in `fileMetrics` map
4. **operations/*-ops.ts / operations/*-format.ts** — Add or update the operation descriptor, input schema, text formatter, and CLI/MCP mapping
5. **mcp/ / cli/commands/** — Expose via existing adapter or new command/tool (add new registrars to `CLI_COMMANDS`)
6. **Tests** — Cover parser extraction, analyzer computation, operation descriptor parity, and adapter output
