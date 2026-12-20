# CLI Reference

36 commands for terminal and CI use. Graph-backed analysis commands have MCP parity and auto-cache the index to `.codebase-intelligence/`; workflow commands cover `check`, `ci`, `doctor`, local hooks/history, config migration, and agent adoption (`init`, `skills`).

Run it as `npx codebase-intelligence@canary <command>`, or install `codebase-intelligence@canary` globally and call `codebase-intelligence <command>`. The unpinned package name resolves to the stable 2.x release, which has no `skills` command. The examples below use the global binary name.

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
| `threshold-disabled` | Supply the project's minimum explicitly. A zero minimum always passes. |
| `below-minimum` | Review the highest-risk files. `feedback.scoreGap` gives the points needed to reach the first passing two-decimal score. |
| `no-scored-files` | Check the scan root, language support and file selection before relying on the score. |
| `static-coverage` | Generate Istanbul statement counts for the analyzed directory. All coverage values are estimates. |
| `partial-coverage` | Inspect files with `coverageSource: "static-tests"` and check whether the coverage report includes them. |

`coverage.measuredFiles` counts files with statement data, including files with zero hits. `coverage.estimatedFiles` counts static test associations and their absence. These add up to `coverage.totalFiles`. The older `coveredFiles` counter includes positive estimates. Regenerate coverage after edits, then pass `feedback.recheckArgs` to the CLI from the analyzed directory to recompute health at the same minimum.

**Exit codes:** `0` when score is at least `minScore`; `1` when score is below `minScore`; `2` for invalid input.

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

**Baseline:** `--baseline <path>` drops known findings before the `check` gate is evaluated. `ci.failOn` and `ci.maxWarnings` from the config, and an explicit `--fail-on`, apply to the findings that remain. `baseline.ignoredFindings` counts the dropped findings.

**Formats:** same as `check`, with the overall verdict added: compact and text start with `CI <VERDICT> [...]`, markdown and PR comments have one `**Verdict:**` line, the badge is `pass`/`fail`, SARIF sets `runs[0].properties.verdict`, and annotations end with a `::error` or `::notice` line. `codeclimate` is a bare issue array with no verdict field, so its exit code is the verdict. `--comment markdown` emits a PR-comment-safe markdown envelope. `--changed-workspaces` includes changed workspace and cross-package cycle facts in JSON output. `--history` writes finding fingerprints and counts to `.codebase-intelligence/history.json`.

### doctor

Read-only setup auditor.

```bash
codebase-intelligence doctor [path] [--profile local|ci|agent|mcp] [--agent codex|claude|cursor|generic] [--json]
```

**Output:** status, checks, evidence, exact fix commands, and docs links. Doctor checks runtime, package manager, config schema, graph build, cache path, CLI help, MCP registry, CI workflow, and agent instructions, and whether the agent skill is installed and current (`agent.skill`).

`agent.skill` passes when at least one target in the project or user scope is usable (`current`, `customized`, or a live symlink) and nothing is `outdated`, dangling or looping. It warns when a copy is outdated, a link is dangling or loops back on itself, or no scope has the skill. The evidence lists `scope/agent: state` for each target, a skill managed by the `skills` CLI is labelled with its lock file, and each dangling or looping link is listed as `<scope>: needs a manual review: <path> is a link that …`. The fix is the same command `skills status` prints for those targets (`npx codebase-intelligence@canary skills install|upgrade` with the real `--scope` and `--agents`, or, for an install your own user lock owns, the fixed `npx skills update codebase-intelligence --global --yes`; a project `skills-lock.json` gets a manual-review line and no command); it never removes anything. No fix is offered for a state that only you can resolve, such as an edited copy or a link: when links are the only problem, the fix says to review them in the evidence yourself.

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

`--skill` uses the same engine as `skills` for the user-scope Claude copy (`~/.claude/skills/codebase-intelligence/SKILL.md`): it creates a missing skill and replaces an unedited outdated copy, but leaves an edited copy, a copy newer than this CLI, a symlink (including a symlinked parent directory), an install owned by the `skills` CLI and a `skills` lock that cannot be read alone. Those are reported as `skipped` with the reason, for example `skipped   <path>  (edited locally)`, and `--json` carries `skill: { "path", "action": "skipped", "reason" }`. `unchanged` means the copy already matches. A write the filesystem refuses is `failed` with its error as `reason`: `init` still prints its report and exits `1` with `Error: the global skill could not be written.` on stderr. `reason` is absent for `created`, `updated` and `unchanged`. To update that copy later, run `npx codebase-intelligence@canary skills upgrade --scope user --agents claude`.

### skills

Detect, install, and upgrade the agent skill that ships in this package
(`skills/codebase-intelligence/SKILL.md`). The CLI reads that one file from the installed
package at run time, so the skill always matches the CLI you run.

```bash
codebase-intelligence skills <status|install|upgrade> [path] [--scope project|user] [--agents <list>] [--force] [--json]
```

| Scope | `agents` target | `claude` target (Claude Code) |
|---|---|---|
| `project` (default) | `<repo>/.agents/skills/codebase-intelligence/SKILL.md`, the shared directory Codex, Cursor, Gemini CLI, GitHub Copilot and others read | `<repo>/.claude/skills/codebase-intelligence/SKILL.md` |
| `user` | `~/.agents/skills/codebase-intelligence/SKILL.md` (Codex only) | `~/.claude/skills/codebase-intelligence/SKILL.md` |

`--scope` defaults to `project`, always. The project root is the git repository containing `[path]`
(default: the current directory); outside a repository, `[path]` itself is the root, so an
explicit non-git directory is written to and reported as that directory, never as your home.
A repository rooted at your home directory (a dotfiles repo) does not count as the project, so
a directory under it with no repository of its own is its own root, and `doctor` agrees.
`--scope user` targets the home directory and only the two paths above. Cursor, Gemini CLI and
Copilot use other user folders that this command does not manage; install there with
`npx skills add -g`. A missing `[path]` exits `2`.
`--agents` takes the ids `agents` and `claude` (default: both). It takes a comma list
(`--agents agents,claude`) or repeats (`--agents agents --agents claude`); the result is the
union, and a repeated id counts once. An unknown id, or a flag with no id in it, exits `2`, and
the other `init` agents have no skill directory and are rejected.

| Action | What it does |
|---|---|
| `status` | Read-only. Reports one state per target, plus the exact fix command. Exits `0` once it has reported (a skipped or non-current target is not an error), `2` for invalid input, `1` if the shipped skill cannot be read. |
| `install` | Writes missing targets. Idempotent: a second run reports `unchanged` and leaves the files byte-identical. Never changes an existing file. Exits `1` when a write fails, after reporting every target. |
| `upgrade` | Replaces `outdated` targets. `customized` and `newer` targets (and installs owned by the `skills` CLI) are kept unless `--force`. Never creates missing targets. Exits `1` when a write fails, after reporting every target. |

| State | Meaning |
|---|---|
| `missing` | No `SKILL.md` at the target. |
| `current` | Matches the shipped skill. |
| `outdated` | An unedited copy whose content differs from the shipped one and is older or cannot be ordered against it, or an unedited copy written by an earlier release. Safe to replace. |
| `newer` | An unedited copy whose content differs and whose version is provably higher than this CLI's. Left alone (no doctor warning, no fix); `upgrade --force` replaces it, which downgrades it. |
| `customized` | Edited, or not recognisable as an untouched copy of any release. Replaced only by `upgrade --force`. |
| `symlink` | A link on the path: the `codebase-intelligence` directory, its `SKILL.md`, or a parent directory (`.agents`, `.claude`, `skills`). Never followed or replaced, with or without `--force`; the link target is not touched. A link whose destination is gone is reported as `dangling-symlink`, and one that leads back to itself (a link to its own name, or two links pointing at each other) as `symlink-loop`. Both are listed in `manualReview`. |
| `blocked` | A non-directory is in the way, or the file cannot be read. Left alone. |

Every directory on the way to `SKILL.md` is checked with `lstat` before anything is written, so
a symlinked parent is reported and skipped, not written through. A replacement is written to a
temporary file in the same directory and renamed over the old one; the old file's permissions
are kept.

**When a copy is outdated.** The skill's frontmatter carries `metadata.version` and
`metadata.content-sha256`, the hash of the file without those two lines. The rule uses content,
not version order:

| Installed copy | State |
|---|---|
| Identical bytes | `current` |
| Same body hash as the shipped skill, under any `metadata.version` (a repo checkout, a canary, a release) | `current` |
| Its own marker matches its content (an untouched copy), the body differs, and its version is provably higher than the CLI's | `newer` |
| Its own marker matches its content (an untouched copy), the body differs, and its version is lower, the same, or cannot be ordered | `outdated` |
| Unmarked text written by earlier releases (known hash) | `outdated` |
| Marker present, but the content no longer hashes to it | `customized` |

The version stamp alone never makes a copy outdated: the skills CLI can install the repository's
file (stamped `3.0.0-canary.0`) and a published CLI (stamped `3.0.0-canary.<sha>`) still reports
it `current`.

**Version order.** Only two things order two versions reliably, and only then is a copy `newer`:

| Copy vs CLI | Order |
|---|---|
| Higher `major.minor.patch` (`3.1.0` vs `3.0.0-canary.<sha>`, `4.0.0-canary.<sha>` vs `3.0.0`) | copy is newer |
| The release of the same `major.minor.patch` against a prerelease (`3.0.0` vs `3.0.0-canary.<sha>`) | the release is newer, as in semver |
| Two prereleases of one version (`3.0.0-canary.aaaaaaa` vs `3.0.0-canary.zzzzzzz`) | no order: canary suffixes are commit SHAs |
| A version that is not `x.y.z[-pre][+build]` | no order |

When a version cannot be ordered, the copy is treated as "differs" (`outdated`), never as newer,
and `upgrade` aligns it with the CLI you run, so a canary CLI replaces an untouched copy from
another canary. Two teammates on different canaries with different skill content can therefore
still replace each other's committed copy; two on different release versions cannot, because
`upgrade` never lowers a `newer` copy. After editing `SKILL.md` or bumping the version, run
`pnpm skill:stamp`; the publish workflow stamps the canary version the same way.

**Installs owned by the `skills` CLI.** [`skills`](https://github.com/vercel-labs/skills)
(`npx skills add`) records what it installs in `<repo>/skills-lock.json` (project) or
`~/.agents/.skill-lock.json` (global; `$XDG_STATE_HOME/skills/.skill-lock.json` when that
variable is set and non-empty). Which locks apply follows the directory a copy lives in, not the
scope you ran with: `~/.agents/skills` is the global install and also the project install of a
project rooted at the home directory (compared by real path), so there every command reads three
locks, whichever scope it ran in (`status`, `install`, `upgrade`, `init --skill` and `doctor`):
`<home>/skills-lock.json`, the user lock the skills CLI reads in this environment (the XDG one when
`XDG_STATE_HOME` is non-empty, else the default), and the default `~/.agents/.skill-lock.json`.
Setting `XDG_STATE_HOME` hides the default lock from the skills CLI, not the copies it described,
so the default lock is read anyway. Paths that reach the same file count once (a link, a link on
the way, or a hard link: same device and inode). A project rooted anywhere else reads its own
`skills-lock.json` only. When exactly one lock lists `codebase-intelligence`, `status` reports it
as `managedBy` and `install` and `upgrade` skip it (`action: "skipped"`). `skills add` links
`.claude/skills` to the shared `.agents/skills` copy, so the `claude` target shows as `symlink`.
Only `upgrade --force` rewrites a managed copy; the lock then still describes the old content.
`npx skills update` works from the lock, not the file, so it cannot be relied on to restore the
copy (for a local source, skills@1.10.1 prints `No project skills to update.`).

What `fixes` and `manualReview` then hold depends on who wrote the lock:

| Lock that owns the copy | `fixes` | `manualReview` |
| --- | --- | --- |
| Project `skills-lock.json` (in the repository), any scope, any source, copies outdated or all missing | empty | one sentence with the lock file and the recorded source as quoted data |
| User lock the skills CLI reads, outdated copy, `github`, `gitlab` or `git` source with a `skillPath` (`managedBy.updatable: true`) | `npx skills update codebase-intelligence --global --yes` | empty |
| User lock the skills CLI reads, any other source (`local`, `node_modules`, `well-known`, `download`, no `skillPath`, no source), or every copy missing | empty | the same one sentence |
| User lock the skills CLI does not read (see below) | empty | one sentence, no command |

A project lock is a file of the repository, so whoever wrote the repository wrote it. Nothing is run
on its strength: not `npx skills update`, not `npx skills install`, not `npx skills sync --yes`,
because on a fresh clone each of them fetches and installs whatever the lock names. The user lock is
your own file, so the one fixed command above is offered when the skills CLI can act on that
source; it takes no argument from the lock. The recorded source is shown as quoted data (cut at
200 characters) and no command is built from it. The text output after `upgrade --force` likewise
says to re-add the copy from its source with the skills CLI yourself.

**A user lock the skills CLI cannot see.** With `XDG_STATE_HOME` set to a folder, the skills CLI
reads `$XDG_STATE_HOME/skills/.skill-lock.json` only. When the lock that lists
`codebase-intelligence` is another file (typically the default lock an earlier install wrote),
`status` still reports it as `managedBy` and `install`, `upgrade` and `init --skill` skip the copy,
but `fixes` is empty and `manualReview` holds one sentence saying that a skills command would act
on the wrong lock, so no command is printed: run the skills CLI with `XDG_STATE_HOME` unset, then
run `skills status` again.

**A relative `XDG_STATE_HOME` is ambiguous.** The XDG rule calls a relative path invalid, while
the skills CLI joins it as given and so reads it from the folder it runs in. Both are consulted:
the default lock and `<current folder>/<value>/skills/.skill-lock.json`. When they are the same
file, or neither lists the skill, nothing changes. When exactly one lists it, that lock is
reported as `lockProblem` (`unclear which user lock applies`), every write is skipped and `fixes`
is empty; when both list it, it is the usual two-locks problem. The value is shown as quoted data.

**Text from a repository is shown as quoted data.** A link destination, a lock's recorded source
and the version a copy carries come from files someone else may have written, so the text output
prints each of them as one JSON string literal, cut at 200 characters: a newline, an escape
sequence, a bidirectional control or a line separator in it appears as `\n`, `\u001b`, `\u202e`
and cannot start a line of its own, such as a forged `Fix:` or `Review:`. `--json` keeps the value
as it is, because a program reads it as data. Paths (the project root, the copies, the lock files)
and the fixed sentences are printed as they are, except that on every printed line of `skills`,
`init` and `doctor` text, a control, bidirectional or invisible character (soft hyphen,
zero-width characters, invisible operators, tag characters) is written as `\uXXXX`: a folder
whose name holds a newline and `Fix: …` cannot forge a line either. Ordinary paths are unchanged.

Only a lock file that does not exist (`ENOENT`) means "not managed". Any lock that applies can
stop writes: one that cannot be read (for example `EACCES`, or a directory), is not valid JSON, is
not a JSON object, has no `skills` map or a `skills` value that is not an object, lists the skill
as something other than an object, or is a link whose destination does not exist; and two locks
that both list `codebase-intelligence`, with the same source or not, because it is then unclear
which one owns the install. The first such lock is reported as `lockProblem: { lockFile, reason }`
(`null` otherwise), `install` and `upgrade` skip every write (`action: "skipped"`), `fixes` is
empty because a printed command would be skipped too, and the problem is the first entry of
`manualReview` (text output: `Review: …`). A valid empty map (`"skills": {}`), a map that lists
other skills only and a missing file stay "not managed", and a link to a readable lock is read
through. Nothing here edits, removes or repairs a lock; `upgrade --force` replaces an existing
copy anyway. `doctor` names the lock in its evidence (the `needs a manual review` line), and its fix
then only says to review that evidence yourself; it recommends no install or upgrade command while
one blocks. Likewise, `doctor` offers an install of missing copies only when no copy is outdated
and no link is dangling or looping: such an install would leave the warning in place, so the fix
is then the manual review (or the upgrade command, when one can be printed).

**`fixes`.** Each command is safe and non-destructive, runnable as printed from the directory you
ran in on a machine that has only `npx` (no global install), shell-quoted when a path needs it,
and only listed when it would succeed: missing or outdated targets get
`npx codebase-intelligence@canary skills install|upgrade --scope <scope> --agents <ids>` (plus the
base path when you ran from another directory). When that base path holds a control,
bidirectional or invisible character, which every printed line escapes, the printed command would
name another folder, so none is listed: `manualReview` says to run `skills status` from that folder
itself, where the command needs no path. A command only installs a missing copy or
upgrades an unedited one; none removes, moves or replaces anything. Customized copies, live links
and blocked entries get no command because only you can decide (`upgrade --force` for an edited
copy). The text output prints each as `Fix: <command>`.

**`manualReview`.** What only a person can resolve, one sentence each (text output: `Review:
<sentence>`), never a command: a skills lock that cannot be understood (see above, always first),
the source a lock records when no command may be built from it (every project lock, and a user lock the skills CLI cannot act on), and a link whose destination does not exist or that
loops back on itself. A link can sit on any level of the path, including `.claude` itself, the
folder that holds all of Claude Code's own files. Nothing here removes, edits or replaces any of
them, and no printed command does either. Resolve them yourself, then run `skills status` again;
an automated caller should show these to its user and stop.

**JSON (`--json`)** — stable keys, in this order:

```json
{
  "cliVersion": "3.0.0",
  "command": "status",
  "scope": "project",
  "root": "/path/to/repo",
  "shipped": {
    "version": "3.0.0",
    "sha256": "<64 hex chars>",
    "source": "/path/to/node_modules/codebase-intelligence/skills/codebase-intelligence/SKILL.md"
  },
  "targets": [
    {
      "agent": "agents",
      "path": "/path/to/repo/.agents/skills/codebase-intelligence/SKILL.md",
      "state": "missing",
      "installedVersion": null,
      "entry": null
    }
  ],
  "summary": { "missing": 1, "current": 0, "outdated": 0, "newer": 0, "customized": 0, "symlink": 0, "blocked": 0 },
  "managedBy": null,
  "lockProblem": null,
  "fixes": ["npx codebase-intelligence@canary skills install --scope project --agents agents"],
  "manualReview": []
}
```

- `command` is `status`, `install`, or `upgrade`. `root` is the project root or the home directory (user).
- `shipped.version` is the version marker of the shipped file; `cliVersion` is the CLI's own version (canaries carry a commit suffix).
- `installedVersion` is the version marker found in the target, or `null` (missing, link, or a copy without markers).
- `entry` is `null` unless something other than a plain file or a missing path is on the way: `{ "path", "kind", "detail" }` where `path` is the offending entry, `kind` is `symlink`, `symlink-without-skill`, `dangling-symlink`, `symlink-loop` (state `symlink`) or `unexpected-type`, `unreadable` (state `blocked`), and `detail` is the link destination, the expected type for `unexpected-type` (`directory` for a folder on the way, `file` for `SKILL.md` itself) or the error code for `unreadable`.
- `managedBy` is `null` or `{ "tool": "skills-cli", "lockFile", "sourceType", "source", "updatable" }` (`sourceType` and `source` are `null` when the lock does not record them; `updatable` is `true` only for a `github`, `gitlab` or `git` source that records a `skillPath`, the entries `skills update --global` can act on).
- `lockProblem` is `null` or `{ "lockFile", "reason" }` for a lock that exists but could not be read or understood; `skipped` then covers every write (see above).
- `fixes` and `manualReview` are lists of strings (see above): `fixes` holds commands to run, `manualReview` holds links only you can resolve and is never run.
- `install` and `upgrade` add `action` (`created`, `updated`, `unchanged`, `skipped`, `failed`) and `error` to every target and set `state` to the state after the command. `skipped` means the target needed attention but was left alone (`customized` or `newer` without `--force`, `symlink`, `blocked`, managed). `failed` means the write was attempted and the filesystem refused it (for example `EACCES`): `error` holds the message, `state` is what the target was before, and nothing was left half-written. `error` is `null` for every other action. `summary` then counts actions (`created`, `updated`, `unchanged`, `skipped`, `failed`) instead of states.
- Invalid input (unknown action, scope or agent, `--force` outside `upgrade`, missing path) exits `2` with a message on stderr and nothing on stdout. A failure while reading prints `Error: <message>` and exits `1`.
- A write that fails does not stop the run: every target is attempted and reported, `--json` still prints the whole object, the text output shows the `failed` row with its error, and the exit code is `1` with `Error: <n> target(s) could not be written.` on stderr. Targets that did succeed stay written; run the same command again after fixing the cause (it only touches what is still missing or outdated).

```bash
codebase-intelligence skills status --json
codebase-intelligence skills install --scope user
codebase-intelligence skills upgrade --scope user --agents claude
```

## Flags

| Flag | Available On | Description |
|------|-------------|-------------|
| `--json` | All commands | Output stable JSON to stdout |
| `--force` | All commands | Re-parse even if cached index matches HEAD. On `skills upgrade`: also replace edited skills and installs owned by the `skills` CLI |
| `--metric <m>` | hotspots | Metric to rank by (default: coupling) |
| `--limit <n>` | hotspots, search, opportunities, processes | Max results |
| `--limit <n>` | dead-exports | Max files (default: 20) |
| `--mode <m>` | duplicates | Clone mode: strict, mild, weak |
| `--min-tokens <n>` | duplicates | Minimum function body token count (default: 30) |
| `--skip-local` | duplicates | Ignore families confined to one file |
| `--trace <id>` | duplicates, highways | Return evidence for one family/opportunity id |
| `--scope <s>` | changes, map, drift, skills | Git diff scope for `changes`; directory/module scope for `map` and `drift`; `project` or `user` for `skills` |
| `--depth <n>` | dependents, map | Max traversal depth |
| `--cohesion <n>` | forces | Min cohesion threshold (default: 0.6) |
| `--tension <n>` | forces | Min tension threshold (default: 0.3) |
| `--escape <n>` | forces | Min escape velocity threshold (default: 0.5) |
| `--module <m>` | dead-exports | Filter by module path |
| `--entry <name>` | processes | Filter by entry point name |
| `--focus <name>` | map, drift | Focus on one symbol, file, or scope |
| `--context-budget <n>` | map | Approximate token budget for context pack |
| `--min-score <n>` | drift, health | Minimum drift score to report; minimum health score before exit 1 |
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
| `--agents <list>` | init, skills | Comma-separated agents, non-interactive (`init` default: agents,claude; `skills` default: both skill targets) |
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
