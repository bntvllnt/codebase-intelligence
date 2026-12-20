# Codebase Intelligence - Claude Code Rules

## Project Overview

npm package that analyzes TypeScript codebases — parses source, builds dependency graphs, computes architectural metrics, and exposes everything via MCP stdio for LLM-assisted code understanding.

## Architecture

```
src/
  types/index.ts      <- All TypeScript interfaces (single source of truth)
  parser/index.ts     <- TS Compiler API parser (files, functions, imports)
  graph/index.ts      <- graphology graph builder + circular dep detection
  analyzer/index.ts   <- Metrics engine (PageRank, betweenness, cohesion, tension, churn, complexity, blast radius, dead exports)
  mcp/index.ts        <- MCP stdio server (16 tools, 2 prompts, 3 resources)
  mcp/hints.ts        <- Next-step hints for MCP tool responses
  server/graph-store.ts <- Global graph state (shared by CLI + MCP)
  impact/index.ts     <- Symbol-level impact analysis + rename planning
  search/index.ts     <- BM25 search engine
  process/index.ts    <- Entry point detection + call chain tracing
  community/index.ts  <- Louvain clustering
  persistence/index.ts <- Graph export/import to .code-visualizer/
  install/index.ts    <- Agent adoption: managed-block engine + per-agent files (init)
  install/skills.ts   <- Agent skill engine: shipped skills/ SKILL.md -> .agents/.claude skill dirs (skills command, init --skill, doctor)
  config/index.ts     <- Config discovery + zod validation (codebase-intelligence.json)
  rules/index.ts      <- Rules engine + registry (check command + MCP check tool)
  cli.ts              <- CLI entry point (commander)
skills/
  codebase-intelligence/SKILL.md <- The only copy of the agent skill (ships in the package; edit, then `pnpm skill:stamp`)
docs/
  architecture.md     <- Pipeline, module map, data flow, design decisions
  data-model.md       <- All TypeScript interfaces with field descriptions
  metrics.md          <- Per-file + module metrics, force analysis, complexity scoring
  mcp-tools.md        <- 16 MCP tools: inputs, outputs, use cases, selection guide
specs/
  active/             <- Current spec
```

## Pipeline

```
CLI args -> Parser (TS AST) -> Graph Builder (graphology) -> Analyzer (metrics) -> MCP stdio
```

## Key Conventions

### TypeScript
- ESM modules (`"type": "module"`)
- Bundler module resolution
- Strict mode enabled
- All internal imports use `.js` extension (ESM convention)
- Types defined in `src/types/index.ts` — import from there, never duplicate
- `import type` for type-only imports (enforced by ESLint)

### Dependencies
- **graphology** — graph data structure. Import as `import Graph from "graphology"`. Use as both constructor and type.
- **graphology-metrics** — PageRank, betweenness. Default imports from subpaths.
- **@modelcontextprotocol/sdk** — MCP server. Uses `McpServer` class with `server.tool()` registration.
- **typescript** — used as a library (Compiler API), not just a dev tool.
- **zod** — MCP tool input validation.
- **commander** — CLI argument parsing.

### Quality Gates

```bash
npm run lint        # ESLint (strict typescript-eslint)
npm run typecheck   # tsc --noEmit
npm run build       # tsc
npm run test        # vitest
```

All four must pass before shipping. Run in order: lint -> typecheck -> build -> test.

**CI is the merge gate (BLOCKING).** The full pipeline (lint → typecheck → build → test incl. E2E → coverage) runs in `.github/workflows/ci.yml`. Red CI blocks merge. Never suppress to pass a gate — no `eslint-disable`, no `@ts-ignore`/`@ts-expect-error`, no skipped tests. Fix the cause.

## Release Protocol

### Version Bumping

| Change Type | Bump | Example |
|-------------|------|---------|
| New MCP tools, new metrics | minor | 1.0.1 → 1.1.0 |
| Bug fixes, description changes, doc sync | patch | 1.1.0 → 1.1.1 |
| Breaking: removed tool, changed tool params | major | 1.1.0 → 2.0.0 |

### Release Flow

```
1. All quality gates pass (lint → typecheck → build → test)
2. Bump version in package.json, then run `pnpm skill:stamp` (a test fails until SKILL.md carries the new version)
3. Commit: "chore(release): bump to vX.Y.Z"
4. Tag: git tag vX.Y.Z
5. Push: git push origin main --tags
6. Publish: pnpm publish:npm
```

### Commands

```bash
# Bump version (edit package.json, then:)
git add package.json && git commit -m "chore(release): bump to vX.Y.Z"
git tag vX.Y.Z
git push origin main --tags

# Publish to npm (runs lint → typecheck → build → test → publish)
pnpm publish:npm
```

### Prerequisites
- `npm login` completed on your machine
- npm account/package permissions set
- if npm 2FA is enabled, provide OTP during publish

### What `pnpm publish:npm` does
1. lint
2. typecheck
3. build
4. test
5. `npm publish --access public`

### ESLint Rules
- Strict type-checked config (`strictTypeChecked`)
- No `any` — use `unknown` + type guards
- No unused vars (except `_` prefix)
- Consistent type imports enforced
- Explicit return types on non-expression functions
- MCP handlers exempt from `require-await` and `no-deprecated` (SDK constraints)

## Security Rules

- Validate and clamp all MCP tool input parameters
- No filesystem access beyond the parsed graph data

## File Conventions

- New analysis metrics go in `src/analyzer/index.ts`
- New MCP tools go in `src/mcp/index.ts` (register with `server.tool()`)
- Types always in `src/types/index.ts`

## Common Pitfalls

- graphology's `getNodeAttribute()` returns `unknown` — always cast with `as Type | undefined`
- `path.sep` differs on Windows vs Linux — normalize to forward slashes for cross-platform
- Parser's `walkDir` tracks visited dirs to prevent symlink loops
- Circular dep detection uses iterative DFS (not recursive) to avoid stack overflow
- MCP tool handlers must be async (SDK requirement) even if they don't await

## Documentation (`docs/`)

LLM knowledge base for building this tool. Single source of truth per topic:

| Doc | Covers | Update When |
|-----|--------|-------------|
| `docs/architecture.md` | Pipeline, module map, data flow, design decisions | New module or pipeline change |
| `docs/data-model.md` | All TypeScript interfaces (mirrors `src/types/index.ts`) | Type changes |
| `docs/metrics.md` | Per-file + module metrics, force analysis, complexity scoring | New metric added |
| `docs/mcp-tools.md` | 16 MCP tools with inputs/outputs/use cases | New tool or param change |

## Testing (BLOCKING)

- Test runner: vitest
- Test files: `src/**/*.test.ts`, `tests/**/*.test.ts`
- Run: `npm test` or `npx vitest run`

### Coverage Policy (ENFORCE)

- Every new function, endpoint, or behavior MUST have tests
- Every bug fix MUST include a regression test
- Target: maximum coverage — if code exists, it should be tested
- No feature or fix ships without corresponding tests
- Every CLI command, flag, MCP tool, and metric maps to at least one E2E scenario — a surface with no E2E is an incomplete feature (BLOCKING)

### Real Environment Tests (MANDATORY)

- **NEVER mock internal modules** — use real parser, real graph, real analyzer
- **NEVER mock graphology** — build real graphs with real data
- **NEVER mock filesystem for parser tests** — use real fixture directories with real `.ts` files
- **Only mock external third-party APIs** that require network/auth (none currently)
- Integration tests > unit tests. Test the pipeline, not isolated functions.

### Test Patterns

| Layer | Test Approach |
|-------|--------------|
| Parser | Real `.ts` fixture files on disk, assert parsed output |
| Graph | Real parsed files -> real graph builder, assert nodes/edges |
| Analyzer | Real graph -> real metrics, assert values |
| MCP | Real MCP server instance, assert tool responses |
| CLI | Real process execution — spawn built binary, assert stdout/stderr/exit + side-effects |

### E2E (CLI + MCP) — BLOCKING

- Every CLI command and every MCP tool MUST have an E2E test that exercises the REAL surface — spawn the built binary (`node dist/cli.js …` / `npx codebase-intelligence …`) or a real MCP stdio server — and asserts real output, exit code, and any files/side-effects. No internal mocks (see Anti-Patterns).
- Full lifecycle for stateful commands: e.g. `init` asserts the files it writes, idempotency (re-run is safe), and `--json` shape — not just exit 0.
- New command, new flag, or new MCP tool = new or updated E2E test in the same change. A behavior change with no E2E update fails the gate.
- "E2E" here means CLI/MCP real-process tests. Browser E2E (Playwright/Maestro) does NOT apply — this package has no UI. This project rule overrides the global ui-testing rule.

### Anti-Patterns (NEVER)

- NEVER use `jest.mock()` or `vi.mock()` for internal modules
- NEVER create fake/stub graph objects — build them through the real pipeline
- NEVER skip tests because "it's just config"
- NEVER write tests that pass regardless of implementation (test behavior, not existence)
