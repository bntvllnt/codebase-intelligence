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
  parser/index.ts      <- Parse orchestration + imports/exports/call sites + git churn/test detection
  parser/type-facts.ts <- Type signatures, parameters, consumed/produced shape facts
  parser/duplication.ts <- Function-body clone token extraction
  parser/symbols.ts    <- Symbol inventory + symbol complexity
  parser/dynamic-imports.ts <- Literal import() edges + which exports each one consumes
  parser/binding-scope.ts   <- Syntactic scope resolution (shadowing, property names) for namespace bindings
  graph/index.ts       <- graphology graph + symbol/type graph + circular dep detection
  analyzer/index.ts    <- All metric computation
  graph-loader/index.ts <- Shared parse/build/analyze/cache pipeline + progress events
  core/index.ts        <- Shared result computation (MCP + CLI)
  operations/index.ts  <- Analysis operation descriptors + typed input schemas
  operations/formatters.ts <- Result-object text formatters for CLI commands
  duplication/index.ts <- Duplicate family detection + trace evidence
  config/index.ts      <- Config discovery + zod validation
  config/gates.ts      <- Gate precedence (flag > command key > shared key > default) and shared score/count rules
  rules/index.ts       <- Rules engine + registry (check command + MCP check tool)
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
  mcp/index.ts         <- 29 MCP tools for LLM integration
  mcp/hints.ts         <- Operation-keyed next-step hints for MCP tool responses
  impact/index.ts      <- Symbol-level impact analysis + rename planning
  search/index.ts      <- BM25 search engine
  process/index.ts     <- Entry point detection + call chain tracing
  community/index.ts   <- Louvain clustering
  persistence/index.ts <- Graph export/import to .codebase-intelligence/
  persistence/index-dir.ts <- Canonical cache path + legacy .code-visualizer/ migration
  persistence/cache-key.ts <- Cache signature from HEAD, worktree content, CLI version, parser settings
  install/index.ts     <- Agent adoption: managed-block engine + per-agent file targets + skill
  server/graph-store.ts <- Global graph state (shared by CLI + MCP)
  cli.ts               <- Entry point, CLI commands + MCP fallback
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

startMcpServer(codebaseGraph)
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
- **Validate before indexing**: `ci`, `check`, and `health` read the config before they load the graph, and `ci` also reads the selected baseline (`resolveCiInputs`), so a usage error exits 2 before anything is written to `.codebase-intelligence/`, a report, or the history. The validated input is passed on to `runCi`/`runCheck`, which do not read the files again; callers that pass nothing load them themselves. `runCi` returns the baseline it applied on `result.appliedBaseline` for in-process callers; no output format prints the ids.
- **Shared graph-load pipeline**: CLI commands and MCP stdio startup both use `src/graph-loader/` for path checks, legacy cache migration, cache reuse, parse/build/analyze, optional persistence, and stderr progress events.
- **graphology**: In-memory graph with O(1) neighbor lookup. PageRank and betweenness computed via graphology-metrics.
- **Batch git churn**: Single `git log --all --name-only` call, parsed for all files. Avoids O(n) subprocess spawning.
- **Monorepo import resolution**: Root `tsconfig.json` path aliases and local `package.json` package names resolve to source files before graph construction.
- **Large repo fallback**: Above 1500 TypeScript files, the parser uses AST-only extraction to keep file/import/export analysis available without TypeScript program OOM.
- **Dead export detection**: Cross-references parsed exports against edge symbol lists. May miss `import *` or re-exports (known limitation).
- **Dynamic imports**: A `CallExpression` on the `import` keyword whose first argument is a string or no-substitution template literal (parentheses, `as`, `satisfies` and `!` around it are looked through) is found at any depth, resolved with the same alias, `.js` → `.ts` and index rules as a static specifier, and becomes a file edge marked `isDynamic` (only when no static import of the same file exists). Non-literal `import(expr)`, `require()` and type-position `import("x").T` add no edge. Consumption is syntactic (`src/parser/dynamic-imports.ts`, scope resolution in `src/parser/binding-scope.ts`) and therefore identical in full-program and AST-only modes:
  - Destructuring, member access with a literal key, and `.then` callbacks consume only the names they read. A promise chain that hands the module on unchanged is followed to the next link: `then()` without a handler or with a non-callable one (the global `undefined`, `null`, `true`, `false`, a literal, `void 0`), `catch()` and `finally()`. A parameter, variable or import that is itself named `undefined` is an unknown handler, not the global, so it consumes everything. The first runtime parameter of an inline `.then` handler is analysed; a TypeScript `this` parameter is erased at runtime, so it is skipped.
  - A namespace variable is resolved by binding, not by spelling. A parameter, `var`, `let`, `const`, `catch` variable, `for` head variable or function/class expression name of the same name in an inner scope is a different variable and its uses are ignored. Three scope rules matter for accuracy: a `let` or `const` in a `for`, `for…in` or `for…of` head belongs to that loop (its condition, update and body read it; it does not shadow itself, while an unrelated loop that redeclares the name does shadow), and a `var` in a function body is hoisted to the body but is not visible in that function's parameter default expressions, which still see the function's own parameters, and a function's parameters and body names apply only to its parameters, return type and body. A computed member name (`{ [m.used](m) {} }`, also getters, setters, static and generator methods) and the decorators of a method or of one of its parameters are evaluated in the enclosing scope, so a same-named parameter or body `var` does not shadow them. The reverse holds too: a body `var` is not credited with a read in its method's computed name or in a parameter default. Property names, class and interface members, object keys, labels and type names are not reads. Reads of the variable itself that are not a member access, a literal element access or a destructuring consume everything.
  - Type-only wrappers around a use of the namespace (`m!`, `m as T`, `<T>m`, `m satisfies T`, parentheses, in any nesting) are looked through, so `(m as T).used` consumes `used` and `const { used } = m as T` destructures it. `await` is not a type-only wrapper and is not looked through for a namespace use.
  - Guarantee: for a literal `import()` that resolves to a file, every export that the code reads through a form listed above (a destructured name, a member access with a plain string-literal key, the first parameter of an inline `.then` handler, and the forwarding links) is recorded as consumed, in both analysis modes. Any other use of the module consumes every export of the target (and of its `export *` sources) instead of guessing, which can keep an export alive that is really dead. Conservative cases that consume everything: the namespace is passed, returned, spread, stored, aliased (`const n = m`), exported or reassigned; the handler is not an inline function (`.then(handler)`, a spread argument), is a name `undefined` that a parameter, variable or import shadows, or is a non-callable value other than `null`, `true`, `false`, a literal or `void …` (an object or array literal, for example); an inline regular function reads implicit `arguments` in its parameters, its body, or a computed member name or decorator of anything nested in it (a nested regular function's own parameters and body have their own `arguments`); the handler parameter is a rest parameter or an array pattern; a destructuring has a rest element or a computed key other than a plain string literal (`{ ["used"]: u }` is precise, `{ [k]: u }` is not); a literal key wrapped in parentheses or a type assertion (`m[("used")]`, `m["used" as const]`); a type query of the namespace (`(m as typeof m).used`, `m satisfies typeof m`), which reads the whole namespace.
  - Limits that remain, where the result can still be wrong: a module that is reached only through a form that creates no edge (non-literal `import(expr)`, `require()`, type-position `import("x").T`) has no consumer, so its used exports can be reported dead; code that reads the namespace or `arguments` by string (`eval`, `new Function`, `with`) is not modelled and can hide a use; a type-position `typeof m.x` counts as a use of `x`, and so does a use in code that never runs, which can keep a really dead export alive.
  - Cycles: a dynamic edge is an ordinary edge of the file graph, so it can close a circular dependency (`a.ts` imports `b.ts` and `b.ts` calls `import("./a.js")`). Such a cycle is detected and reported like a static one by `overview`, `modules`, the workspace cycle facts and the `no-circular-deps` rule of `check` and `ci` (error by default). Cycle detection and scoring are unchanged, and a reported cycle lists files only, so it does not say which of its edges is dynamic; look for `isDynamic` on the edges in `file` output.
- **Graceful degradation**: Non-git dirs get churn=0, no-test codebases get coverage=false. Never crashes.
- **Built-in scanner excludes**: Generated indexes, build outputs, coverage, framework caches, and agent worktrees are skipped before TypeScript program creation.
- **Graph persistence**: CLI commands always cache the graph index to `.codebase-intelligence/`. A legacy `.code-visualizer/` cache is migrated when canonical cache is absent. Cache reuse requires matching HEAD, dirty/untracked file-content fingerprint, CLI version, and parser cache settings. MCP mode (`codebase-intelligence <path>`) requires `--index` to persist the cache.

## Adding a New Metric

Vertical slice through all layers:

1. **types/index.ts** — Add field to `FileMetrics`, `ParsedFile` / `ParsedExport`, or `SymbolTypeFacts` if extracted at parse time
2. **parser/index.ts / parser/type-facts.ts / parser/symbols.ts** — Extract raw data from AST or external source (git, filesystem)
3. **analyzer/index.ts** — Compute derived metric, store in `fileMetrics` map
4. **operations/index.ts / operations/formatters.ts** — Add or update the operation descriptor, input schema, text formatter, and CLI/MCP mapping
5. **mcp/index.ts / cli.ts** — Expose via existing adapter or new command/tool
6. **Tests** — Cover parser extraction, analyzer computation, operation descriptor parity, and adapter output
