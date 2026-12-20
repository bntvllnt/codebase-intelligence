<div align="center">

# codebase-intelligence

**CLI-first codebase analysis for TypeScript projects.**

Parse your codebase, build a dependency graph, compute architectural metrics, and query everything from your terminal/CI. MCP support is included as an optional secondary interface.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D18-brightgreen)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)](https://www.typescriptlang.org)

</div>

---

## Quick Start

### CLI (recommended)

```bash
npx codebase-intelligence@canary overview ./src
```

Common workflows:

```bash
npx codebase-intelligence@canary hotspots ./src --metric complexity --limit 10
npx codebase-intelligence@canary opportunities ./src --limit 10
npx codebase-intelligence@canary duplicates ./src --mode mild --min-tokens 30
npx codebase-intelligence@canary impact ./src parseCodebase
npx codebase-intelligence@canary dead-exports ./src --limit 20
npx codebase-intelligence@canary changes ./src --json
npx codebase-intelligence@canary boundaries ./src --preset layered --list --json
```

### MCP (optional)

```bash
claude mcp add -s user -t stdio codebase-intelligence -- npx -y codebase-intelligence@canary .
```

## Table of Contents

- [Features](#features)
- [Installation](#installation)
- [CLI Usage](#cli-usage)
- [Agent Adoption](#agent-adoption)
- [MCP Integration (Secondary)](#mcp-integration-secondary)
- [Metrics](#metrics)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Limitations](#limitations)
- [Release](#release)
- [Security](#security)
- [Contributing](#contributing)
- [License](#license)

## Features

- **24 CLI commands** for architecture analysis, dependency impact, duplicate families, focused map/context packs, content drift, health scoring, boundary enforcement, Highways convergence, improvement opportunities, dead code detection, search, CI rules, and agent setup
- **Machine-readable JSON output** (`--json`) for automation and CI pipelines
- **Auto-cached index** in `.codebase-intelligence/` for fast repeat queries
- **Cache migration facts** in JSON (`cacheDir`, `legacyCacheDir`, `migrated`, `gitignoreUpdated`, `warnings[]`)
- **Quality metrics** — PageRank, betweenness, coupling, cohesion, tension, churn, cyclomatic/cognitive complexity, blast radius, dead exports, test coverage, escape velocity, risk, maintainability, and CRAP score
- **Symbol-level analysis** — callers/callees, symbol importance, impact blast radius
- **BM25 search** — ranked keyword search across files, symbols, and type/shape facts
- **Process tracing** — detect entry points and execution flows through the call graph
- **Codebase maps + context packs** — focused file/symbol/test graph with deterministic evidence IDs and token-bounded context for agents
- **Content drift** — report-only detection for file/name/scope/side-effect/shape/test placement mismatch with stable evidence
- **Health score** — CI-gateable composite score with per-file maintainability, CRAP, coverage source, and risk hotspots
- **Highways analysis** — find repeated routes that bypass canonical dataflow paths and synthesize safe proposed highways
- **Community detection** — Louvain clustering for natural file groupings
- **Agent adoption** — `init` writes per-agent instruction files; `skills` installs, checks, and upgrades the agent skill so AI agents query CI before grep/read
- **MCP parity (secondary)** — same analysis and rules gate available as 25 MCP tools, 2 prompts, and 3 resources

## Installation

Run directly with npx (no install):

```bash
npx codebase-intelligence@canary overview ./src
```

Or install globally:

```bash
npm install -g codebase-intelligence@canary
codebase-intelligence overview ./src
```

3.0.0 is published on the `canary` npm tag. Keep `@canary` in every `npx` and install command: the
unpinned name resolves to the stable 2.x release, which has no `skills` command.

## CLI Usage

```bash
codebase-intelligence <command> <path> [options]
```

### Commands

| Command | What it does |
|---|---|
| `overview` | High-level codebase snapshot |
| `hotspots` | Rank files by metric (coupling, churn, complexity, cognitive complexity, blast radius, coverage, risk, etc.) |
| `file` | Full context for one file |
| `search` | BM25 keyword and shape search |
| `changes` | Git diff analysis with risk metrics |
| `dependents` | File-level blast radius |
| `modules` | Module architecture + cross-dependencies |
| `forces` | Cohesion/tension/escape-velocity analysis |
| `dead-exports` | Unused export detection |
| `opportunities` | Ranked code-quality and refactoring opportunities |
| `duplicates` | Duplicate function families (`strict`, `mild`, `weak`) |
| `groups` | Top-level directory groups + aggregate metrics |
| `symbol` | Callers/callees and symbol metrics |
| `impact` | Symbol-level blast radius |
| `rename` | Reference discovery for rename planning |
| `processes` | Entry-point execution flow tracing |
| `map` | Focused codebase graph + token-bounded context pack |
| `drift` | Report-only content drift findings with evidence and recommendations |
| `health` | CI-gateable health score with maintainability, CRAP, coverage, and risk hotspots |
| `boundaries` | Architecture boundary zones, allow/forbid import rules, and violation evidence |
| `highways` | Repeated route convergence, canonical path opportunities, and synthesis proposals |
| `clusters` | Community-detected file clusters |
| `owners` | Ownership, bus-factor, and risk grouping |
| `architecture` | Evidence-backed extraction/seam/locality recommendations |
| `workspaces` | Package workspace scope and changed-workspace detection |
| `lsp` | Advisory editor diagnostics snapshot or minimal LSP server |
| `watch` | Local watch readiness and debounced analysis events |
| `check` | Rules-engine gate for CI, including opt-in dead-code and dependency gates |
| `ci` | One PR quality gate around check, changes, health, formats, baselines, and history |
| `doctor` | Read-only setup auditor for local, CI, MCP, and agent workflows |
| `explain` | Explain one analyzer rule and next action |
| `migrate-config` | Dry-run config migration to `codebase-intelligence.json` |
| `hooks` | Plan or install local hooks that run the same CI gate |
| `history` | Read local finding history from `.codebase-intelligence/` |
| `init` | Set up AI agents to use CI — writes per-agent instruction files (skill opt-in via `--skill`) |
| `skills` | Detect, install, and upgrade the agent skill (`status`, `install`, `upgrade`) |

### Useful flags

| Flag | Description |
|---|---|
| `--json` | Stable JSON output |
| `--force` | Rebuild index even if cache is valid |
| `--limit <n>` | Limit results on supported commands |
| `--metric <m>` | Select ranking metric for `hotspots` |
| `--scope <s>` | Select git diff scope for `changes`; directory/module scope for `map` and `drift` |
| `--mode <m>` | Select clone mode for `duplicates`: `strict`, `mild`, `weak` |
| `--min-tokens <n>` | Minimum duplicate token size for `duplicates` |
| `--skip-local` | Ignore duplicate families confined to one file |
| `--trace <id>` | Return token evidence for one duplicate family |
| `--focus <name>` | Focus `map` or `drift` on one symbol, file, or scope |
| `--context-budget <n>` | Bound `map` context pack size |
| `--min-score <n>` | Minimum drift score for `drift` findings; minimum health score before `health` exits 1 |
| `--score` | Print compact `health` score text |
| `--preset <name>` | Run `boundaries` with `bulletproof`, `layered`, `hexagonal`, or `feature-sliced` |
| `--list` | List resolved `boundaries` zones and rules |
| `--format <fmt>` | Export `map` as `markdown`, `json`, `dot`, or `graphml`; export `check`/`ci` as `text`, `json`, `sarif`, `markdown`, `annotations`, `pr-comment-github`, `pr-comment-gitlab`, `badge`, `codeclimate`, or `compact` |
| `--operation <verb>` | Focus `highways` on one operation verb |
| `--shape <name>` | Focus `highways` on one type/DTO shape |
| `--production` | Exclude test/dev files from production-risk `check`/`ci` output |
| `--changed-since <ref>` | Line-level `check`/`ci` filtering from a git diff |
| `--diff-file <path>` | Line-level `check`/`ci` filtering from a unified diff file |

The scanner always excludes common generated and agent-workspace directories such as `.codebase-intelligence/`, legacy `.code-visualizer/`, `.next/`, `dist/`, `coverage/`, `.worktrees/`, and `.claude/worktrees/`.

Analysis commands with `--json` and `init --json` include a top-level `cache` object with the canonical cache path, legacy cache path, migration status, `.gitignore` update status, and non-fatal cache warnings.

For full command details, see [docs/cli-reference.md](docs/cli-reference.md).

## Agent Adoption

codebase-intelligence has the data — but AI agents only benefit if they actually
*query* it instead of defaulting to grep/read. `init` closes that gap.

```bash
codebase-intelligence init                  # interactive picker (TTY)
codebase-intelligence init --agents claude,cursor
codebase-intelligence init --all --skill    # every agent + global skill
codebase-intelligence init --yes            # non-interactive defaults
```

Nothing is written unless you choose it. On a terminal, `init` shows an interactive
picker (`AGENTS.md` + `CLAUDE.md` preselected); non-interactively it defaults to those
two. The global skill is **opt-in** (`--skill`). It writes an idempotent, marked
instruction block ("query CI before grep/read") into each selected agent's native file:

| Layer | Target | Default |
|---|---|---|
| Repo instructions | `AGENTS.md`, `CLAUDE.md` | selected |
| Repo instructions | `.cursor/rules/*.mdc`, `.github/copilot-instructions.md`, `GEMINI.md`, `CONVENTIONS.md` (Aider) | opt-in |
| Portable skill | `~/.claude/skills/codebase-intelligence/SKILL.md` | opt-in (`--skill`) |

Writes are idempotent — only content between the
`<!-- codebase-intelligence:start -->` / `:end` markers is ever touched, so re-running
is safe and your own edits are preserved.

### AI agent skill

The package ships one skill, `skills/codebase-intelligence/SKILL.md`. The CLI copies it into the
directories agents scan, in the repo (project scope, the default) or in your home directory
(user scope).

| Scope | `.agents/skills/` (`--agents agents`) | `.claude/skills/` (`--agents claude`) |
|-------|---------------------------------------|----------------------------------------|
| `project` (default) | `<repo>/.agents/skills`, shared by Codex, Cursor, Gemini CLI, GitHub Copilot and others | `<repo>/.claude/skills` (Claude Code) |
| `user` | `~/.agents/skills` (Codex only) | `~/.claude/skills` (Claude Code) |

`--scope user` writes only those two directories. Cursor, Gemini CLI and Copilot read other
folders in your home directory, which this command does not manage; install the skill for them
with the `skills` CLI (below) or in project scope. Outside a Git repository the directory you
pass as `[path]` (default: the current one) is the project root; the CLI never falls back to
your home directory unless you pass `--scope user`. A Git repository rooted at your home
directory (a dotfiles repo) does not count as the project.

```bash
codebase-intelligence skills status              # missing / current / outdated / newer / customized / symlink / blocked
codebase-intelligence skills install             # write missing skills (project scope)
codebase-intelligence skills upgrade             # replace outdated, unedited copies
codebase-intelligence skills install --scope user --agents claude    # ~/.claude/skills only
```

- `status` never changes anything and exits `0` once it has reported (`2` for invalid input, `1` if the shipped skill cannot be read). A missing or outdated copy this CLI may write comes with a `Fix:` command that works
  as printed; when there is none, there is nothing to run. Edited and newer copies are kept, and
  what only a person can resolve (a link, an install a skills lock owns, a path that cannot be
  printed as typed) is a `Review:` line (`manualReview`) with no command; no command is ever
  built from a skills lock. `--json` returns the stable machine shape
  ([docs/cli-reference.md](docs/cli-reference.md#skills)).
- **Outdated means "the content differs from this CLI's", not "older".** The check compares
  content, not version stamps: a copy with the same content under another stamp (a repo
  checkout, a canary, a release) is `current`. An untouched copy with different content is
  `outdated`, so a canary and a stable build can each upgrade the other, unless its version is
  provably higher than the CLI's: then it is `newer` and `upgrade` keeps it, so teammates on
  different CLI versions do not flip a committed file. Only a higher `x.y.z`, or a release of
  the same `x.y.z` as a canary (`3.0.0` is newer than `3.0.0-canary.<sha>`), orders two
  versions. Two canaries carry commit SHAs, have no order, and stay `outdated`.
- `upgrade` keeps files you edited unless you pass `--force`. It never writes through a symlink
  or a symlinked parent directory; those are reported and skipped.
- `codebase-intelligence doctor` warns when the skill is outdated, dangling or installed nowhere.
- Already ran `init --skill`? Same engine and same file. Update that copy with
  `npx codebase-intelligence@canary skills upgrade --scope user --agents claude`.
- On the canary channel use `npx codebase-intelligence@canary skills upgrade`.

### Using the `skills` CLI instead

Straight from the repository, without installing the package:

```bash
npx skills add bntvllnt/codebase-intelligence --skill codebase-intelligence
npx skills add bntvllnt/codebase-intelligence --skill codebase-intelligence --global
```

That uses the [`skills`](https://github.com/vercel-labs/skills) CLI, which finds
`skills/<name>/SKILL.md` in the repo and records the install in `skills-lock.json` (project) or
`~/.agents/.skill-lock.json` (global, or `$XDG_STATE_HOME/skills/.skill-lock.json` when that
variable is set). `codebase-intelligence skills status` reads those files: a skill listed there
is reported as managed by the `skills` CLI, its symlinks show up as `symlink`, and `install` and
`upgrade` leave it alone. What `status` then prints depends on which lock owns the copy. A
`skills-lock.json` lives in the repository, so whoever wrote the repository wrote it: nothing is
run from it, and the source it records is shown as quoted data for you to review. The user lock
(`~/.agents/.skill-lock.json`) is yours, so when it is the one the `skills` CLI reads and records a
git source (`github`, `gitlab` or `git`) with a `skillPath`, `status` prints the fixed `npx skills
update codebase-intelligence --global --yes`; any other source, or a lock the `skills` CLI does not
read, is left for you to review. The locks that apply follow the folder
the copy lives in: under your home directory `skills-lock.json`, the lock the `skills` CLI reads
and the default `~/.agents/.skill-lock.json` are all read, whichever scope you run in and whatever
`XDG_STATE_HOME` says (a relative `XDG_STATE_HOME` is ambiguous, so it blocks writes instead of
being trusted). A lock that cannot be read or understood (not JSON, no `skills` map, a
dangling link, or two locks that both list the skill) blocks every write and is shown for you to
review; nothing here edits it, and no command is built from what a lock says. Only
`upgrade --force` rewrites a managed copy; the lock then still describes the old content, and
`npx skills update` works from the lock and cannot be relied on to restore the copy, so re-add it
yourself with the `skills` CLI from the source the lock records.

## MCP Integration (Secondary)

Running without a subcommand starts the MCP stdio server (backward compatible):

```bash
npx codebase-intelligence@canary ./src
```

### Claude Code (manual)

Add to `.mcp.json`:

```json
{
  "mcpServers": {
    "codebase-intelligence": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "codebase-intelligence@canary", "./src"],
      "env": {}
    }
  }
}
```

### Cursor / VS Code

Add to `.cursor/mcp.json` or `.vscode/mcp.json`:

```json
{
  "servers": {
    "codebase-intelligence": {
      "command": "npx",
      "args": ["-y", "codebase-intelligence@canary", "./src"]
    }
  }
}
```

For MCP tool details, see [docs/mcp-tools.md](docs/mcp-tools.md).

## Metrics

| Metric | What it reveals |
|--------|-----------------|
| **PageRank** | Most-referenced files (importance) |
| **Betweenness** | Bridge files between disconnected modules |
| **Coupling** | How tangled a file is (fan-out / total connections) |
| **Cohesion** | Does a module belong together? (internal / total deps) |
| **Tension** | Is a file torn between modules? (entropy of cross-module pulls) |
| **Escape Velocity** | Should this module be its own package? |
| **Churn** | Git commit frequency |
| **Complexity** | Average cyclomatic and cognitive complexity of exports/symbols |
| **Blast Radius** | Transitive dependents affected by a change |
| **Dead Exports** | Unused exports (safe to remove) |
| **Test Coverage** | Whether a test file exists for each source file |
| **Risk Score** | Composite file risk from complexity, churn, coupling, size, blast radius, and test reachability |
| **Maintainability Index** | Health-derived 0-100 per-file maintainability score |
| **CRAP Score** | Complexity x uncovered-code risk, using Istanbul coverage when present or static test reachability otherwise |

## Architecture

```text
codebase-intelligence <command> <path>
        |
        v
   +---------+     +---------+     +----------+
   | Parser  | --> | Graph   | --> | Analyzer |
   | TS AST  |     | grapho- |     | metrics  |
   |         |     | logy    |     |          |
   +---------+     +---------+     +----------+
        |
        +--> CLI output (default)
        +--> MCP stdio (optional mode)
```

1. **Parser** — extracts files, functions, and imports via TypeScript Compiler API.
2. **Graph** — builds dependency/call graphs with [graphology](https://graphology.github.io/).
3. **Analyzer** — computes file/module/symbol metrics.
4. **Interfaces** — CLI is primary; MCP is available for agent integrations.

## Requirements

- Node.js >= 18
- TypeScript codebase (`.ts` / `.tsx` files)

## Limitations

- TypeScript-focused analysis
- Static analysis only (no runtime tracing)
- Call graph confidence varies by symbol resolution quality

## Release

Publishing is automated through GitHub Actions. See [CHANGELOG.md](CHANGELOG.md) for
release notes.

### Normal CI (before release)

- `CI` workflow runs on every PR and push to `main`:
  - lint → typecheck → build → test

### 3.0.0 canary

Every push to `main` runs the quality checks. The Publish workflow packs the CLI,
installs the tarball in a temporary project, checks its version and analyzes
`src/health`. A current, passing build publishes `3.0.0-canary.<short-sha>` to
npm with trusted publishing and provenance. A numeric SHA starting with zero
gets a `g` prefix for SemVer compatibility.

```sh
npx codebase-intelligence@canary --version
npx codebase-intelligence@canary health . --json
```

Manual runs on `main` use the same canary channel. Duplicate versions fail
before publication. Set the repository variable `CANARY_ENABLED` to `false`
to pause publication. Stable installs use `latest`. Resuming stable releases
requires a separate workflow change.

## Security

Please do not report security vulnerabilities in public issues.

- Read [`SECURITY.md`](SECURITY.md) for supported versions and disclosure guidance.
- Use GitHub Security Advisories or private maintainer contact for sensitive reports.

## Contributing

Contributions are welcome.

Start here:
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — setup, workflow, testing, and PR expectations
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — community standards
- [`SECURITY.md`](SECURITY.md) — vulnerability reporting

Quick setup:

```bash
git clone https://github.com/bntvllnt/codebase-intelligence.git
cd codebase-intelligence
pnpm install
pnpm dev          # tsx watch mode
pnpm test         # vitest
pnpm lint         # eslint
pnpm typecheck    # tsc --noEmit
pnpm build        # production build
pnpm verify:cli-real        # default real-repo CLI matrix (this repository)
pnpm verify:cli-real:heavy  # large-repo matrix; set CBI_REAL_HOME or CBI_REAL_TARGETS
```

## License

[MIT](LICENSE)
