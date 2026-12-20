# Metrics Reference

All metrics are computed per-file and stored in `FileMetrics`. Module-level aggregates in `ModuleMetrics`.

## Per-File Metrics

| Metric | Type | Range | Source | Description |
|--------|------|-------|--------|-------------|
| **pageRank** | number | 0-1 | graphology-metrics | Importance in dependency graph. Higher = more central. |
| **betweenness** | number | 0-1 | graphology-metrics | How often file bridges shortest paths between others. Normalized. |
| **fanIn** | number | 0-N | graph in-degree | Count of files that import this file. |
| **fanOut** | number | 0-N | graph out-degree | Count of files this file imports. |
| **coupling** | number | 0-1 | derived | `fanOut / (max(fanIn, 1) + fanOut)`. 0=pure dependency. Leaf consumers (fan_in=0) score < 1.0. |
| **tension** | number | 0-1 | entropy | Evenness of pulls from multiple modules. >0.3 = tension. |
| **isBridge** | boolean | - | derived | `betweenness > 0.1`. Bridges separate clusters. |
| **churn** | number | 0-N | git log | Number of commits touching this file. 0 if not a git repo. |
| **cyclomaticComplexity** | number | 1-N | AST | Avg cyclomatic complexity of exported functions. Counts: if, case, catch, for, while, do, &&, \|\|, ??. |
| **blastRadius** | number | 0-N | BFS | Count of transitive dependents. If this file changes, N files are potentially affected. |
| **deadExports** | string[] | - | cross-ref | Export names without a recorded consumer. Named references through `export *` barrels count as consumption. Literal dynamic `import()` consumes exactly the names it destructures or reads (`const { a } = await import(…)`, `(await import(…)).a`, `.then(({ a }) => …)`), following `then()`, `catch()` and `finally()` links that pass the module through; a same-named variable in an inner scope is not a use of the namespace. A namespace that escapes analysis (passed, returned, spread, stored, aliased, exported, read through implicit `arguments`, a rest or array-pattern handler parameter, a non-inline handler, or a handler named `undefined` that is not the global) consumes every export of the target and of what it re-exports with `export *`; see `architecture.md` for the full list of conservative cases and for what is not modelled. |
| **hasTests** | boolean | - | filename match | Whether a matching `.test.ts`/`.spec.ts`/`__tests__/` file exists. |
| **testFile** | string | - | filename match | Relative path to the test file, if found. |
| **isTestFile** | boolean | - | parser | Whether this file IS a test file (`.test.`/`.spec.`/`__tests__/`). Used to filter test files from coverage and coupling hotspots. |

## Module Metrics

| Metric | Type | Range | Description |
|--------|------|-------|-------------|
| **cohesion** | number | 0-1 | `internalDeps / (internalDeps + externalDeps)`. 1=fully internal. |
| **escapeVelocity** | number | 0-1 | Readiness for extraction. High = few internal deps, many external consumers. |
| **verdict** | string | LEAF/COHESIVE/MODERATE/JUNK_DRAWER | Single non-test file = LEAF (cohesion meaningless). Otherwise: cohesion >= 0.6 = COHESIVE, >= 0.4 = MODERATE, else JUNK_DRAWER. |

## Health Metrics

| Metric | Range | Source | Description |
|--------|-------|--------|-------------|
| **maintainabilityIndex** | 0-100 | derived | Per-file score from complexity, LOC, churn, coupling, blast radius, and test reachability. Higher is better. |
| **crapScore** | 0-N | derived | `complexity^2 * uncovered^3 + complexity`. Coverage comes from root-local Istanbul coverage when present, otherwise static test reachability. Lower is better. |
| **riskScore** | 0-100 | derived | Composite risk from low maintainability, complexity, churn, coupling, size, and blast radius. Used by `hotspots --metric risk`. Higher is riskier. |

## Force Analysis

| Signal | Threshold | Meaning |
|--------|-----------|---------|
| **Tension file** | tension > 0.3 | File pulled by 2+ modules with roughly equal strength. Split candidate. Type hubs (`types.ts`, `constants.ts`, `config.ts`) and entry points (`cli.ts`, `main.ts`, `app.ts`, `server.ts`) get suppressed split recommendations. |
| **Bridge file** | betweenness > 0.05, connects 2+ modules | Removing it disconnects parts of the graph. Critical path. |
| **Leaf module** | 1 non-test file | Single-file module. Cohesion is degenerate (no internal deps possible). Not a problem — use `find_hotspots(metric='coupling')` for high-coupling concerns. |
| **Junk drawer** | module cohesion < 0.4, 2+ non-test files | Module with mostly external deps. Needs restructuring. |
| **Extraction candidate** | escapeVelocity >= 0.5 | Module with 0 internal deps, consumed by many others. Extract to package. |
| **Shallow module** | many exports per file, low LOC per export, low cohesion | Public surface is wide relative to hidden behavior. Complexity likely leaks to callers. |
| **Deep module** | few exports, high LOC per export, reused across modules | Small interface hiding larger useful behavior. Good leverage for callers. |
| **Seam candidate** | exported file/module used by 2+ external modules | Natural place to stabilize an interface and vary implementation behind it. |
| **Locality risk** | tension + blast radius, or bridge + blast radius | Changes to one concept are likely to spread across multiple files/modules. |

## Complexity Scoring

Cyclomatic complexity counts decision points in exported functions:

| AST Node | Count |
|----------|-------|
| `if` statement | +1 |
| `case` clause | +1 |
| `catch` clause | +1 |
| `for`/`for-in`/`for-of` | +1 |
| `while`/`do-while` | +1 |
| `&&`/`\|\|`/`??` operators | +1 |
| Ternary `? :` | +1 |

Each function starts at 1. `cyclomaticComplexity` averages the scores of functions exported and declared in the file. Files without such functions use 1.

## Risk Trifecta

The most dangerous files have all three:
- **High churn** (changes often)
- **High coupling** (many dependents)
- **Low coverage** (no tests)

Use `find_hotspots --metric risk` or `health --json` to find files where complexity, churn, coupling, size, and test reachability compound into one score.
