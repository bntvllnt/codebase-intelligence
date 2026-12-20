# CLI Reference

35 commands for terminal and CI use. Graph-backed analysis commands have MCP parity and auto-cache the index to `.codebase-intelligence/`; workflow commands cover `check`, `ci`, `doctor`, local hooks/history, config migration, and agent adoption.

## Commands

### overview

High-level codebase snapshot.

```bash
codebase-intelligence overview <path> [--json] [--force]
```

**Output:** file count, function count, dependency count, analysis mode/call graph precision, modules (path, files, LOC, coupling, cohesion), top 5 depended files, avg LOC, max depth, circular dep count.

### hotspots

Rank files by metric.

```bash
codebase-intelligence hotspots <path> [--metric <metric>] [--limit <n>] [--json] [--force]
```

**Metrics:** `coupling` (default), `pagerank`, `fan_in`, `fan_out`, `betweenness`, `tension`, `churn`, `complexity`, `cognitive_complexity`, `blast_radius`, `coverage`, `risk`, `escape_velocity`.

### file

Detailed file context.

```bash
codebase-intelligence file <path> <file> [--json] [--force]
```

`<file>` is relative to the codebase root (e.g., `parser/index.ts`).

**Output:** LOC, exports (including additive `typeFacts` when known), imports, dependents, all FileMetrics. Error: prints top 3 similar path suggestions.

### search

BM25 keyword search.

```bash
codebase-intelligence search <path> <query> [--limit <n>] [--json] [--force]
```

**Output:** Ranked results grouped by file, with symbol name, type, LOC, relevance score, and additive `typeFacts` when known. Type facts are indexed, so shape names like `CreateUserInput` find producers/consumers.

### changes

Git diff analysis with risk metrics.

```bash
codebase-intelligence changes <path> [--scope <scope>] [--json] [--force]
```

**Scope:** `staged`, `unstaged`, `all` (default).

### dependents

File-level blast radius: direct + transitive dependents.

```bash
codebase-intelligence dependents <path> <file> [--depth <n>] [--json] [--force]
```

**Output:** direct dependents with symbols, transitive dependents with paths, total affected, risk level (LOW/MEDIUM/HIGH).

### modules

Module architecture with cross-module dependencies.

```bash
codebase-intelligence modules <path> [--json] [--force]
```

**Output:** modules with cohesion/escape velocity, cross-module deps, circular deps.

### forces

Architectural force analysis.

```bash
codebase-intelligence forces <path> [--cohesion <n>] [--tension <n>] [--escape <n>] [--json] [--force]
```

**Output:** module cohesion verdicts, tension files, bridge files, extraction candidates, shallow modules, deep modules, seam candidates, locality risks, summary.

### dead-exports

Find unused exports across the codebase.

```bash
codebase-intelligence dead-exports <path> [--module <module>] [--limit <n>] [--json] [--force]
```

**Output:** dead export count and file count for the whole codebase, files with unused exports, confidence, package-entrypoint evidence, summary. `--limit <n>` caps the files shown (default 20); the summary then also says how many exports and files are shown, and `--json` reports `totalDeadExports`, `totalFiles` and `shownDeadExports`.

### opportunities

Rank code quality and refactoring opportunities for AI agents.

```bash
codebase-intelligence opportunities <path> [--limit <n>] [--json] [--force]
```

**Output:** ranked opportunities with kind, priority, confidence, score, target, evidence, and suggested follow-up commands.

### duplicates

Detect duplicate function families.

```bash
codebase-intelligence duplicates <path> [--mode <mode>] [--min-tokens <n>] [--skip-local] [--trace <id>] [--json] [--force]
```

**Modes:** `strict` preserves identifiers/literals, `mild` normalizes identifiers/literals for renamed clones, `weak` uses deterministic sequence similarity for near-miss clones.

**Output:** duplicate family IDs, member symbols, token counts, similarity threshold/score, and optional trace evidence for one family.

### groups

Top-level directory groups with aggregate metrics.

```bash
codebase-intelligence groups <path> [--json] [--force]
```

**Output:** groups ranked by importance with files, LOC, coupling.

### symbol

Function/class context with callers and callees.

```bash
codebase-intelligence symbol <path> <name> [--json] [--force]
```

**Output:** symbol metadata, additive `typeFacts` when known, fan-in/out, PageRank, betweenness, callers, callees.

### impact

Symbol-level blast radius with depth-grouped impact levels.

```bash
codebase-intelligence impact <path> <symbol> [--json] [--force]
```

**Output:** impact levels (WILL BREAK / LIKELY / MAY NEED TESTING), total affected.

### rename

Find all references for rename planning (read-only by default).

```bash
codebase-intelligence rename <path> <oldName> <newName> [--no-dry-run] [--json] [--force]
```

**Output:** references with file, symbol, and confidence level.

### processes

Entry point execution flows through the call graph.

```bash
codebase-intelligence processes <path> [--entry <name>] [--limit <n>] [--json] [--force]
```

**Output:** processes with entry point, steps, depth, modules touched.

### map

Focused codebase graph plus token-bounded context pack for agents.

```bash
codebase-intelligence map <path> [--focus <symbolOrFile>] [--scope <scope>] [--depth <n>] [--format <format>] [--context-budget <n>] [--json] [--force]
```

**Formats:** `markdown` (default), `json`, `dot`, `graphml`.

**Output:** overview, focus node, nodes, edges, evidence, contextPack (ranked files, symbols, tests, token estimate/budget), and summary. JSON mode includes stable evidence IDs (`evidence-*`) and edge IDs (`edge-*`) for agent-safe references.

### drift

Report-only content drift findings for files whose names, folders, side effects, type shapes, or tests no longer match behavior.

```bash
codebase-intelligence drift <path> [--focus <fileOrSymbol>] [--scope <scope>] [--min-score <n>] [--json] [--force]
```

**Output:** `mode: "report-only"`, baseline status, findings with stable `drift-*` IDs, `kind` (`name-drift`, `scope-drift`, `mixed-responsibility`, `hidden-side-effect`, `shape-drift`, `orphan-scope`, `misplaced-test`), score, severity, declared intent, actual behavior, evidence IDs/summaries, recommendations, and advisory actions. Drift does not fail CI until a baseline/gate is configured.

### health

Compute a CI-gateable codebase health score.

```bash
codebase-intelligence health <path> [--score] [--min-score <n>] [--json] [--force]
```

**Output:** `score`, `minScore`, `verdict`, component scores, coverage source (`static-tests` or root-local Istanbul coverage), per-file `maintainabilityIndex`, `crapScore`, `riskScore`, evidence, hotspots, and advisory actions.

In JSON, inspect `feedback.signals` alongside the verdict. The same fields appear under `health` in CI JSON and in the MCP health result.

| Signal | How to respond |
| --- | --- |
| `threshold-disabled` | Set `thresholds.health.minScore` or pass `--min-score`. A zero minimum always passes. |
| `below-minimum` | Review the highest-risk files. `feedback.scoreGap` gives the points needed to reach the first passing two-decimal score. |
| `no-scored-files` | Check the scan root, language support and file selection before relying on the score. |
| `static-coverage` | Generate Istanbul statement counts for the analyzed directory. All coverage values are estimates. |
| `partial-coverage` | Inspect files with `coverageSource: "static-tests"` and check whether the coverage report includes them. |

`coverage.measuredFiles` counts files with statement data, including files with zero hits. `coverage.estimatedFiles` counts static test associations and their absence. These add up to `coverage.totalFiles`. The older `coveredFiles` counter includes positive estimates. Regenerate coverage after edits, then pass `feedback.recheckArgs` to the CLI from the analyzed directory to recompute health at the same minimum.

**Exit codes:** `0` when score is at least `minScore`; `1` when score is below `minScore`; `2` for invalid input.

**Threshold:** the first one set wins: `--min-score`, then `thresholds.health.minScore` from the project config, then the built-in default of `70`. `ci.minScore` belongs to the `ci` command and is not read here. `minScoreSource` in the JSON (and in the MCP `get_health_score` result) says which one applied: `flag`, `config:thresholds.health.minScore` or `default`. Text output names the config key when the config set the threshold, for example `Min score: 80 (config:thresholds.health.minScore)`. The threshold judges the score as computed, so it applies the same way to static test estimates and to a real Istanbul coverage report. A config value outside 0 to 100 exits `2` with the field path.

### boundaries

Evaluate architecture boundary zones and import rules.

```bash
codebase-intelligence boundaries <path> [--config <path>] [--preset <preset>] [--list] [--json] [--force]
```

**Presets:** `bulletproof`, `layered`, `hexagonal`, `feature-sliced`.

**Config:** top-level `boundaries.zones[]` defines named areas with `patterns[]` and optional `autoDiscover`; `boundaries.rules[]` defines directed `from -> allow/forbid` import rules. Explicit `--preset` overrides discovered boundary config for ad hoc inspection.

**Output:** resolved zones, rules, checked edge count, unassigned file count, stable boundary violation IDs, `forbidden-edge`, `disallowed-edge`, and `risky-re-export-chain` kinds, source/target files, zones, imported/re-exported symbols, evidence, and advisory actions.

**Exit codes:** `0` when no boundary violations are found; `1` when violations are found; `2` for invalid input.

### highways

Find repeated routes that should converge on one canonical operation path.

```bash
codebase-intelligence highways <path> [--operation <verb>] [--shape <name>] [--min-routes <n>] [--propose] [--trace <id>] [--json] [--force]
```

**Output:** route opportunities with `bypass`, `cowpath`, or `synthesis` kind, operation, shape, sink, canonical/proposed node, route chains, bypass routes, duplicated callees when present, evidence, blast radius, recommendation, context pack, and optional synthesis proposal (`name`, `file`, `signature`, `skeleton`, `reroutePlan`, `cycleSafety`).

### clusters

Community-detected file clusters (Louvain algorithm).

```bash
codebase-intelligence clusters <path> [--min-files <n>] [--json] [--force]
```

**Output:** clusters with files, file count, cohesion.

### owners

Group ownership and bus-factor risk.

```bash
codebase-intelligence owners <path> [--group-by owner|package|directory] [--effort <n>] [--json] [--force]
```

**Output:** files, groups, hotspots, owner/package/directory keys, bus-factor, churn, risk score, and evidence.

### architecture

Rank extraction, seam, tension, and locality recommendations.

```bash
codebase-intelligence architecture <path> [--json] [--force]
```

**Output:** recommendations with stable IDs, kind, title, effort, score, affected files, evidence, and contextPack commands.

### workspaces

Detect package scopes, changed workspaces, and cross-package cycles.

```bash
codebase-intelligence workspaces <path> [--base <ref>] [--changed] [--json] [--force]
```

**Output:** workspace name/path/file count, changed flag, per-workspace cycle evidence, cross-package cycle evidence, and summary.

### lsp

Start a minimal advisory LSP server or print a diagnostics snapshot.

```bash
codebase-intelligence lsp <path> [--diagnostics] [--json] [--force]
```

**Output:** diagnostics and hover facts when `--diagnostics` or `--json` is used. Without those flags, the command starts a stdio LSP server with advisory diagnostics and hovers.

### watch

Keep analysis warm while editing.

```bash
codebase-intelligence watch <path> [--once] [--debounce <ms>] [--json] [--force]
```

**Output:** readiness snapshot in `--once`/`--json` mode. Without `--once`, emits debounced change events.

### check

Rules-engine gate for CI.

```bash
codebase-intelligence check <path> [--config <path>] [--format <fmt>] [--fail-on <severity>] [--gate <mode>] [--base <ref>] [--changed-since <ref>] [--diff-file <path>] [--production] [--quiet] [--summary] [--json] [--force]
```

**Formats:** `text` (default), `json`, `sarif`, `markdown`, `annotations`, `pr-comment-github`, `pr-comment-gitlab`, `badge`, `codeclimate`, `compact`.

**Fail-on:** `error` (default), `warn`, `never`.

**Gate modes:** `all` (default), `new-only`.

**Output:** pass/warn/fail verdict, findings, suppression ledger, and summary counts. Findings include stable `fingerprint` and advisory `actions[]`; cleanup/security findings may also include `kind`, `confidence`, and `evidence`. Summary counts include `suppressed` and `staleSuppressions`; `--summary` prints those counts when present. Exit code `0` on pass, `1` when the configured gate fails, `2` for invalid config or arguments.

**Rules:** `no-comments` (off by default), `no-boundary-violations` (error when top-level `boundaries` config exists), `no-circular-deps` (error), `no-dead-exports` (warn), `no-stale-suppressions` (warn), plus opt-in cleanup/security gates: `no-dead-files`, `no-unused-types`, `no-unused-members`, `no-unused-deps`, `no-secrets`. Dependency findings are scoped to the nearest `package.json` / workspace manifest and include unused, unlisted, type-only, test-only, and runtime-from-devDependencies drift. `ci-ignore-file`, `ci-ignore-next-line`, and JSDoc `@expected-unused` suppressions are reported as active/stale; JSDoc `@public` protects exported cleanup declarations while `@internal` remains checkable. Configure severities in `codebase-intelligence.json`.

### ci

One PR-friendly quality gate around `check`, `changes`, health, baselines, formats, changed workspaces, and local history.

```bash
codebase-intelligence ci <path> [--base <ref>] [--new-only] [--all] [--fail-on error|warn|never] [--min-score <n>] [--max-new <n>] [--baseline <path>] [--format <fmt>] [--output <path>] [--comment markdown] [--summary] [--production] [--changed-since <ref>] [--diff-file <path>] [--changed-workspaces] [--history] [--json] [--force]
```

**Exit codes:** `0` pass, `1` gate failed, `2` invalid config/args, `3` analyzer error.

**Numeric flags:** `--min-score <n>` takes a decimal number from 0 to 100: digits with an optional leading sign and fraction, such as `72.5`, `.5` or `+90`. `--max-new <n>` takes digits only, such as `0` or `12` (at most 2^53−1), so a sign such as `+1` is rejected. Both flags reject anything else (`typo`, `-1`, `1e2`, `0x10`, `50%`, `Infinity`, `NaN`, an empty value), as does a `--min-score` above 100 such as `101`, and exit `2` before analysis. A large `--max-new` such as `101` is a valid limit. `health --min-score` follows the same rule as `ci --min-score`.

**Verdict:** the overall verdict is `fail` when any gate (`check`, `health`, `max-new`) fails, otherwise `pass`. The exit code, the JSON `verdict`, and every output format report that same value. The `check` gate's own `warn` verdict stays in `gates` and `check.verdict`.

**Gate settings:** each setting is read in one place, and the first one set wins (an explicit `0` counts as set). Flags beat the command's own config key, which beats the shared key, which beats the default.

| Setting | 1st | 2nd | 3rd | Default |
| --- | --- | --- | --- | --- |
| Health minimum | `--min-score` | `ci.minScore` | `thresholds.health.minScore` | `0` (health gate off) |
| Max new findings | `--max-new` | `ci.maxNew` | | no `max-new` gate |
| Baseline file | `--baseline` | `baseline` | | no baseline |
| Mode | `--all` or `--new-only` | `ci.gate` | | `new-only` |
| Base ref | `--base` | `ci.base` | | `origin/main` |

`ci` and `health` keep different defaults on purpose: `health` is the health gate and defaults to `70`, while `ci` only enforces a health floor once a flag or a config key asks for one. A project with no settings gets the same scores, verdicts and exit codes as before.

**`ci.gate` is shared with `check`:** the key sets the gate mode for both commands. `check` already read it; `ci` now does too, so `ci.gate: "all"` makes `ci` gate on every finding instead of only new ones. `--new-only` and `--all` still win over the config, so a command that passes `--new-only` keeps its mode.

**Visibility:** in JSON, each gate that has a limit carries `threshold` and `thresholdSource` (`flag`, `config:ci.minScore`, `config:thresholds.health.minScore`, `config:ci.maxNew` or `default`). `health.minScore` and `health.minScoreSource` repeat the health limit, and `baseline.path` and `baseline.source` (`flag` or `config:baseline`) say which baseline was read. Compact, text and markdown output show the limit that was applied, and add the config key in parentheses when the config set it, for example `health 64.81/80 (config:thresholds.health.minScore)`. Annotations add `[config:...=80]` to a gate whose limit came from the config. A limit set by a flag or by the default prints exactly as before.

**Config errors:** a config value that breaks the flag rules is an error that names the key and what is allowed, and never repeats the value: `ci.minScore` and `thresholds.health.minScore` must be numbers from 0 to 100, `ci.maxNew` a non-negative integer, `baseline` a non-empty path. Every command that loads the config reads the whole file, so a bad value anywhere in it fails the command, not only a bad value in a key the command uses. The exit code depends on the command:

| Command | On an invalid config |
|---|---|
| `ci`, `check`, `health` | exit `2`, nothing on stdout. The config is read before the graph is loaded, and `ci` also reads the selected baseline first, so nothing is indexed, reported or recorded. |
| `boundaries`, `doctor` | exit `1`, as for any other failure of these commands |
| MCP `check`, `check_boundaries`, `get_health_score` | the tool returns `isError`; `get_health_score` fails even when `minScore` is passed |

Other analysis commands do not read the config and are unaffected.

**Deprecated `ci.tolerance`:** still accepted, as in earlier releases (a number, `0` or more), and still ignored. A percent tolerance has never been enforced and has no single safe meaning next to a baseline, so nothing converts it. Each command prints one warning on stderr, once per process, that it has no effect and that `ci.maxNew` is an absolute count of new findings. JSON output, MCP framing and exit codes do not change. Use `ci.maxNew` for an allowance.

**Usage errors (exit `2`):** `--comment` accepts only `markdown`, `--all` with `--new-only` is ambiguous, and `--baseline` (or a config `baseline`) must name a usable baseline file (see below). A baseline that cannot be used is an error and never an empty baseline.

**Baseline:** `--baseline <path>` drops known findings before the `check` gate is evaluated. `ci.failOn` and `ci.maxWarnings` from the config, and an explicit `--fail-on`, apply to the findings that remain. `baseline.ignoredFindings` counts the dropped findings. `baseline.path` and `baseline.source` (`flag` or `config:baseline`) name the file that was applied. The fingerprint ids themselves never appear in `ci` output; an in-process caller of `runCi` gets them on `result.appliedBaseline`.

**Baseline file:** the path is read relative to the analyzed directory, and must be an existing regular file that holds JSON in one of three forms: an array of fingerprints, `{ "fingerprints": [...] }`, or `{ "findings": [{ "fingerprint": ... }] }` (the output of `check --format json` works as is, extra fields are ignored). A fingerprint is an opaque string with at least one non-blank character; its format is not checked. Every entry is validated, and one invalid entry (a number, `null`, a blank string, a finding with no `fingerprint`) rejects the whole file with exit `2` and the entry's location, so a typo cannot quietly shrink a baseline. An empty list is valid and matches nothing. An empty `baseline: ""` in the config is an error: remove the key or point it at a file.

**Formats:** same as `check`, with the overall verdict added: compact and text start with `CI <VERDICT> [...]`, markdown and PR comments have one `**Verdict:**` line, the badge is `pass`/`fail`, SARIF sets `runs[0].properties.verdict`, and annotations end with a `::error` or `::notice` line. `codeclimate` is a bare issue array with no verdict field, so its exit code is the verdict. `--comment markdown` emits a PR-comment-safe markdown envelope. `--changed-workspaces` includes changed workspace and cross-package cycle facts in JSON output. `--history` writes finding fingerprints and counts to `.codebase-intelligence/history.json`.

### doctor

Read-only setup auditor.

```bash
codebase-intelligence doctor [path] [--profile local|ci|agent|mcp] [--agent codex|claude|cursor|generic] [--json]
```

**Output:** status, checks, evidence, exact fix commands, and docs links. Doctor checks runtime, package manager, config schema, graph build, cache path, CLI help, MCP registry, CI workflow, and agent instructions.

### explain

Explain one rule.

```bash
codebase-intelligence explain <rule> [--json]
```

### migrate-config

Dry-run config migration to `codebase-intelligence.json`.

```bash
codebase-intelligence migrate-config <path> [--source <name>] [--write] [--json]
```

Default is dry-run and does not mutate source.

### hooks

Plan or install local hooks that run the same CI gate.

```bash
codebase-intelligence hooks install [path] [--apply] [--command <cmd>] [--json]
codebase-intelligence hooks uninstall [path] [--apply] [--json]
```

Default is dry-run. Use `--apply` to write `.git/hooks/pre-commit`.

### history

Read local finding history.

```bash
codebase-intelligence history [path] [--json]
```

### init

Set up AI agents to use codebase-intelligence by writing a managed instruction block
into each selected agent's repo file (`AGENTS.md`, `CLAUDE.md`,
`.cursor/rules/codebase-intelligence.mdc`, `.github/copilot-instructions.md`,
`GEMINI.md`, `CONVENTIONS.md`) and optionally installing the portable skill to
`~/.claude/skills/`. Idempotent — only content between the
`codebase-intelligence:start`/`:end` markers is touched.

Opt-in by design: on a TTY it shows an interactive picker (`AGENTS.md` + `CLAUDE.md`
preselected). Non-interactively (or with `--yes`/`--json`) it defaults to those two.
The global skill is never installed unless `--skill` is passed.

```bash
codebase-intelligence init [path] [--agents <list>] [--all] [--skill] [--gitignore] [--yes] [--json]
```

**Output:** per-file actions (created / updated / unchanged), optional `.gitignore` action, skill install status, and cache facts in JSON mode.

## Flags

| Flag | Available On | Description |
|------|-------------|-------------|
| `--json` | All commands | Output stable JSON to stdout |
| `--force` | All commands | Re-parse even if cached index matches HEAD |
| `--metric <m>` | hotspots | Metric to rank by (default: coupling) |
| `--limit <n>` | hotspots, search, opportunities, processes | Max results |
| `--limit <n>` | dead-exports | Max files (default: 20) |
| `--mode <m>` | duplicates | Clone mode: strict, mild, weak |
| `--min-tokens <n>` | duplicates | Minimum function body token count (default: 30) |
| `--skip-local` | duplicates | Ignore families confined to one file |
| `--trace <id>` | duplicates, highways | Return evidence for one family/opportunity id |
| `--scope <s>` | changes, map, drift | Git diff scope for `changes`; directory/module scope for `map` and `drift` |
| `--depth <n>` | dependents, map | Max traversal depth |
| `--cohesion <n>` | forces | Min cohesion threshold (default: 0.6) |
| `--tension <n>` | forces | Min tension threshold (default: 0.3) |
| `--escape <n>` | forces | Min escape velocity threshold (default: 0.5) |
| `--module <m>` | dead-exports | Filter by module path |
| `--entry <name>` | processes | Filter by entry point name |
| `--focus <name>` | map, drift | Focus on one symbol, file, or scope |
| `--context-budget <n>` | map | Approximate token budget for context pack |
| `--min-score <n>` | drift, health, ci | Minimum drift score to report; minimum health score before exit 1. For health and ci the first value set wins: flag, then `ci.minScore` (ci only), then `thresholds.health.minScore`, then the default (health 70, ci 0) |
| `--max-new <n>` | ci | Most new findings the `max-new` gate allows. Flag, then `ci.maxNew`; no gate when neither is set |
| `--baseline <path>` | ci | Known-findings file that must exist and be valid. Flag, then `baseline` in the config; no baseline when neither is set |
| `--score` | health | Print compact score text |
| `--preset <name>` | boundaries | Preset: bulletproof, layered, hexagonal, feature-sliced |
| `--list` | boundaries | List resolved zones and rules |
| `--operation <verb>` | highways | Focus on one operation verb |
| `--shape <name>` | highways | Focus on one type/DTO shape |
| `--min-routes <n>` | highways | Minimum routes reaching a sink before reporting |
| `--propose` | highways | Include reroute proposal metadata |
| `--min-files <n>` | clusters | Min files per cluster |
| `--no-dry-run` | rename | Actually perform the rename (default: dry run) |
| `--format <fmt>` | map, check | Map export: markdown, json, dot, graphml. Check output: text, json, sarif |
| `--fail-on <severity>` | check | Severity that fails the gate: error, warn, never |
| `--gate <mode>` | check | Gate mode: all, new-only |
| `--base <ref>` | check | Base git ref for new-only gating |
| `--quiet` | check | Suppress output when the result passes |
| `--summary` | check | Print summary counts only |
| `--agents <list>` | init | Comma-separated agents, non-interactive (default: agents,claude) |
| `--all` | init | Target every agent (non-interactive) |
| `--skill` | init | Also install the global Claude skill (opt-in) |
| `--gitignore` | init | Add `.codebase-intelligence/` to `.gitignore` idempotently |
| `-y, --yes` | init | Accept defaults without prompting |

## Behavior

**Auto-caching:** First CLI invocation parses the codebase and saves the index to `.codebase-intelligence/`. Subsequent commands use the cache only when `git HEAD`, dirty/untracked file contents under the analyzed path, the CLI version, and parser cache settings match. Legacy `.code-visualizer/` is migrated when `.codebase-intelligence/` is absent. Add `.codebase-intelligence/` to `.gitignore` manually or run `codebase-intelligence init --gitignore`.

**Cache JSON facts:** Analysis commands with `--json` and `init --json` include a top-level `cache` object:

```json
{
  "cacheDir": "/repo/.codebase-intelligence",
  "legacyCacheDir": "/repo/.code-visualizer",
  "migrated": false,
  "gitignoreUpdated": false,
  "warnings": []
}
```

**Default scanner excludes:** The parser always skips `.git`, `node_modules`, `.codebase-intelligence`, legacy `.code-visualizer`, `.next`, `dist`, `coverage`, `.turbo`, `.cache`, `.worktrees`, and `.claude/worktrees`, even if the target repo has no matching `.gitignore` entry.

**Large repo mode:** Repos above 1500 TypeScript files use a lightweight AST parser by default to avoid TypeScript program OOM. File/import/export/dependency metrics remain available; type-resolved call graph details are reduced. Set `CBI_FULL_PROGRAM_FILE_LIMIT=<n>` to tune the cutoff.

**stdout/stderr:** Results go to stdout. Progress messages go to stderr. Safe for piping (`| jq`, `> file.json`).

**Exit codes:**
- `0` — success
- `1` — runtime error (file not found, no TS files, git unavailable)
- `2` — bad args or usage error

**MCP mode:** Running `codebase-intelligence <path>` without a subcommand starts the MCP stdio server (backward compatible). MCP-specific flags:
- `--index` — persist graph index to `.codebase-intelligence/` (CLI auto-caches, MCP requires this flag)
- `--status` — print index status and exit
- `--clean` — remove `.codebase-intelligence/` and legacy `.code-visualizer/` indexes and exit
- `--force` — re-index even if the cache signature matches
