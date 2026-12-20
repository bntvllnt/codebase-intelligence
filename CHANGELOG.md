# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- Upgrade all dependencies to the newest versions allowed by the 7-day minimum release age; `pnpm audit` and `pnpm audit --prod` report no known vulnerabilities.
  - Runtime: `zod` 4.6.7 (GHSA-mrhx-c7xc-m3w5 has no 3.x fix), `commander` 13.1.0, `graphology` 0.26.0, `typescript` ^5.9.3; transitive `cross-spawn` 7.1.2 (three advisories reached through `@modelcontextprotocol/sdk`).
  - Dev: Vitest and `@vitest/coverage-v8` 5.1.2, `vite` 8.4.2 (GHSA-p4f5-76q4-ffq7), ESLint 10.17.0, `typescript-eslint` 8.75.0, `tsx` 4.23.16.
  - All `pnpm.overrides` are removed: a fresh resolution without them is audit-clean, and the `vite` override held the critical advisory in place.
  - Held: `typescript` 6/7 (6 changes `search` scores; 7 has no JavaScript compiler API), `commander` 14+ (requires Node 20+, while `engines.node` is `>=18`), `@types/node` 23+ (kept at the oldest tested runtime).

### Changed

- **Validation messages use Zod 4 wording.** Field paths, exit codes and MCP `isError` are unchanged for ordinary inputs; for example `limit: Expected number, received string` is now `limit: Invalid input: expected number, received string`.
- **Non-finite and unsafe numbers are rejected.** Numeric options and MCP arguments now refuse `Infinity`, `-Infinity` and integers beyond ±(2^53−1): `forces --cohesion Infinity` or `hotspots --limit 99999999999999999999` exit 2 with a usage error (MCP returns `isError`), where they were accepted before.
- **MCP `tools/list` input schemas** list required arguments under `required`, give integer arguments `maximum: 9007199254740991`, and use `additionalProperties: {}`.
- **Extra positional arguments are still ignored** under Commander 13, which rejects them by default. The `ci` and `init` help descriptions wrap at a different word.

### Added

- **`ci --history` records comparable v2 snapshots, and `history` compares them.**
  New entries carry `schema: 2`, the CI, health and check verdicts under separate names
  (legacy `verdict` stays the check verdict), the health score, floor, gap and coverage counts,
  hashed line-insensitive finding identities (rule + file + message hash, with duplicate counts),
  and the basis a run was measured against: tool version, analysis mode, coverage source,
  effective config hashes, baseline, git shape, the effective scope (new-only base ref and any
  fallback, `--changed-since`, `--diff-file`, `--production`) and gate thresholds. No finding
  messages, source text or config contents are stored. `history [--json]` compares the latest
  entry with the one before it: comparability per metric (health, findings, gates) with reasons,
  verdict changes, a health delta only when comparable, and findings as `added`, `persisting`,
  `noLongerSeen`, `outOfScope`, `newlyInScope` and `moved`. A finding whose file or evaluated
  lines left the scope is never called fixed, a finding whose file or lines only entered the scope
  is never called new, and `moved` needs an identical content hash on exactly one disappeared and
  one appeared file (same rule and message alone prove nothing; content is never stored). Raw
  fingerprint differences are reported only as `newlySeenFingerprints` and
  `noLongerSeenFingerprints` observations. Legacy entries are kept untouched and compare as
  `unknown`. History writing stays opt-in and `ci` output is unchanged without `--history`.
- **History stores no ref names, branch names, commit ids or patches.** `--base` and
  `--changed-since` refs are stored as `{kind: sha|ref, hash}`, where `hash` is a keyed hash
  (HMAC-SHA-256) under a random per-history key kept beside the file in
  `history.json.key` (mode `0600`, never inside `history.json`), so the history alone cannot be
  used to guess a branch name and the same ref still compares equal; a changed ref is still a
  changed scope. `--diff-file` and `--changed-since` runs record a hash of the normalized
  per-file line ranges, so the same lines compare equal whatever the diff file is called. Git
  ref coverage is stored as coarse buckets (remote branches none/one/many, tags none/some)
  plus a digest of the commits `git log --all` sees but HEAD does not reach (`basis.offHead`),
  and health is `not-comparable` when either changes, since churn reads `git log --all`: a
  commit on another local branch, a fetch that advanced a remote branch, or a stash can no
  longer produce a false health trend. Ordinary HEAD progress stays comparable; merging a side
  branch may not. Health no longer depends on the scope: `--all`, `--production`, `--new-only`
  and the diff filters give the same score and stay comparable.
- **The history baseline hash is the baseline `ci` applied.** It is taken from the set of
  fingerprints `ci` held in memory (sorted, deduplicated, serialized as JSON), not from a second
  read of the file, so editing or replacing the file between `ci` and the snapshot cannot change
  it, `["a","b"]` and `["a\nb"]` differ, and order and duplicates do not matter. Raw baseline ids
  are never stored.
- **`ci --history` scores the refs it records.** A cached index now carries the git state
  (ref buckets and the off-HEAD digest) it was built against, and a `--history` run that finds
  different refs, or an index from before this was recorded, re-indexes before it scores, so a
  cache hit can no longer record a health score of old refs next to the new ones. Other commands
  use the cache exactly as before.
- **Finding buckets under a not-comparable run are labelled.** `comparison.findings.status` sits
  next to `added`, `noLongerSeen` and the other buckets in JSON, and the text output marks them as
  observations of two different runs, not a trend. `trend.delta` keeps its key and meaning (the raw
  difference in finding fingerprint counts) and is documented as such.
- **History writes are atomic and concurrency-safe.** Entries go through a temp file and rename
  under a lock with retry and backoff, so parallel `ci --history` runs keep every entry and an
  interrupted write cannot leave a partial file. The lock names its owner with a random token
  and its process start time. A running holder on this host is never displaced, whatever the age
  of its lock or however long it has been paused: the waiter gives up with its warning and the
  gate result is unchanged. A lock is taken over only from a holder that is provably gone (its pid
  is not running, is a zombie, or belongs to a different process now); another host's lock after
  10 minutes without a heartbeat, an unreadable one after 10 seconds. The lock is re-checked just
  before it is replaced, the temp file of a running writer is never cleaned up, and a writer that
  lost its lock, or whose temp file vanished, retries instead of overwriting a newer entry.
  An unreadable history file is moved aside to `history.json.corrupt-<timestamp>` with a warning
  instead of being overwritten. History failures, including a lock still held after 15 seconds,
  print a warning and never change `ci`'s exit code or output. Entries are compact JSON; there is
  no retention or cap, and `docs/cli-reference.md` shows how to prune safely.
- **MCP contract coverage now exercises the remaining explicit todo stories.**
  Search responses are verified as file-grouped with symbol locations and
  `nextSteps`; `symbol_context` is verified for `AuthService`; `detect_changes`
  is verified against a real non-git directory.
- **Durable verification scripts and e2e coverage now replace one-off checks.**
  `verify:cli-real` runs the real compiled CLI against this repo plus available
  sibling real codebases, `test:coverage` uses the stable Vitest runner flags,
  MCP stdio starts through the compiled CLI in an e2e test, and the `init` TTY
  picker is exercised through a pseudo-terminal.

### Fixed

- **`history` no longer reports "no change" when findings were replaced.** It compared only
  fingerprint counts, so swapping one unused dependency for another showed `previous 1 / current 1 /
  delta 0` while both runs failed the same gates. Findings are now compared by identity, with
  `added` and `noLongerSeen` counted separately, and each entry names its CI, health and check
  verdicts instead of storing only the check verdict.
- **`ci --history` no longer silently overwrites an unreadable history file or loses concurrent
  entries.** The previous read-modify-write could drop entries when runs overlapped, an interrupted
  write could leave truncated JSON, and a corrupt file was replaced without a message.

- **`dead-exports --limit` reports true totals.** With `--limit 1` the summary said
  "117 unused exports across 1 files": the export count covered every file while
  the file count covered only the files shown. The summary now gives both totals
  and, when files are hidden, how many exports and files are shown. JSON and the
  MCP `find_dead_exports` result add `totalFiles` and `shownDeadExports`. `--limit`
  is now described as "Max files" in `dead-exports --help` and the MCP schema, and the
  summary uses singular words for one export or one file.
- **`ci` and `health` reject invalid numeric flags with a usage error (exit 2).**
  `--min-score` takes a decimal number from 0 to 100, with an optional sign and
  fraction (`72.5`, `.5` and `+90` are accepted). `--max-new` takes digits only, so
  `+1` is rejected. Exponents, hex, percent signs, `Infinity`, `NaN` and empty values
  are rejected by both. Before, `ci
  --max-new typo` exited 0 with verdict PASS while its `max-new` gate was FAIL,
  `--min-score typo` produced a string threshold, and `--min-score -1` and `101`
  were accepted. An empty `health --min-score ""` no longer silently disables the
  threshold. The overall `ci` verdict is now derived from the gates in one place,
  so it can never be PASS while a gate is FAIL.
- **The `ci` max-new gate summary no longer states a false comparison.** It read
  `189 finding(s) <= 101 allowed` even when the gate failed; it now reads
  `189 finding(s), limit 101` in JSON and in the markdown and PR-comment tables.
- **`ci --baseline` no longer drops the effective config gates.** The baseline is
  applied inside the check run, before the verdict is computed, so `ci.failOn` and
  `ci.maxWarnings` from the config (and explicit `--fail-on`) still apply to the
  findings that remain. Before, any baseline file reset the check gate to
  `failOn: error`, turning a failing run into exit 0.
- **Every `ci` output format reports the overall verdict.** `--min-score 90` at a
  score of 64.87 exited 1 while text, compact and the badge said WARN. The
  compact, text, markdown, PR-comment, badge, SARIF (`runs[0].properties.verdict`)
  and annotations (a closing `::error` or `::notice` line) outputs now carry the
  same PASS/FAIL as the exit code and the JSON `verdict`, and no longer embed the
  check gate's own verdict as if it were the overall one. `codeclimate` is a bare
  issue array with no verdict field; its exit code is the verdict. The first line
  of compact and text output is now `CI <VERDICT> [<gate> <VERDICT>, ...]: ...`.
- **The `ci` JSON `summary` string now matches that first line.** For example
  `CI PASS: 0 error(s), 6 warning(s) — WARN; health 75.34/0.` became
  `CI PASS [check WARN, health PASS]: 0 error(s), 6 warning(s); health 75.34/0.`.
  The summary is display text: agents and scripts should read the structured
  `verdict` and `gates` fields instead of parsing it.
- **`detect_changes` no-git errors no longer leak raw `git diff` usage output.**
  The command now suppresses git stderr and returns the structured
  `Git not available or not in a git repository` error with recovery steps.

## [2.5.0-canary] - 2026-06-30

> Canary base for 2.5.0. Merging to `main` publishes `2.5.0-canary.<sha>` with
> the npm `canary` tag; no stable 2.5.0 release has been cut.

### Changed

- **Base package version moved to `2.5.0` for canary publishing.** The publish
  workflow derives canaries from `package.json`, so this produces
  `2.5.0-canary.<sha>` artifacts while release creation remains manual.
- **CLI docs now include the full 17-command surface.** `check` is documented
  alongside the 15 analysis commands and `init`, matching `--help`.

### Fixed

- **`changes <target>` now analyzes the target repo, not the caller's cwd.** Git
  diff commands run in the requested root with relative paths, so cross-repo
  reviews no longer report the wrong files.
- **`file` accepts paths returned by other commands.** Exact graph paths like
  `src/...` or `app/...` are tried before common-prefix stripping.
- **Subcommand `--force` now consistently bypasses cache.** Analysis commands
  honor command-local and global `--force` flags.
- **Monorepo package parsing honors parent `.gitignore` files.** Generated
  directories such as `.next/` are excluded when the target path is a package
  below the repo root.
- **Invalid enum-like CLI options fail with exit code 2.** Unknown
  `hotspots --metric`, `changes --scope`, and `check --gate` values now return a
  clear usage error instead of silently producing misleading output.
- **`pnpm test` now rebuilds before running dist-backed CLI E2E tests.** This
  prevents stale `dist/cli.js` from masking source changes without parallel
  rebuild churn, and runs Vitest with forked non-parallel file execution to avoid
  worker progress RPC timeouts on the heavy real-codebase suites.

## [2.4.1] - 2026-06-01

### Fixed

- **`--help` rendered the command list twice.** The program description embedded a
  hand-maintained command list that commander also auto-generates, producing two
  command sections with contradictory `init` descriptions — the manual one stale,
  claiming the global skill installs by default (it is opt-in since 2.4.0). The manual
  list is removed; commander is now the single source, with the MCP-mode and starter
  hints appended after it via `addHelpText`.

### Added

- **`init` lifecycle E2E tests** (`tests/cli-init.e2e.test.ts`) — spawn the real binary
  across every mode (`--json`, default, `--all`, `--agents`, unknown-id, empty
  selection, idempotent re-run, missing path, `--skill` opt-in), plus `promptSelection`
  non-TTY fallback tests. The CLI action layer was previously uncovered.

## [2.4.0] - 2026-06-01

### Added

- **`init` command** — agent adoption layer. `codebase-intelligence init [path]` writes
  an idempotent, marked instruction block ("query CI before grep/read") into each
  selected agent's repo file (`AGENTS.md`, `CLAUDE.md`,
  `.cursor/rules/codebase-intelligence.mdc`, `.github/copilot-instructions.md`,
  `GEMINI.md`, `CONVENTIONS.md`) and optionally installs a portable skill to
  `~/.claude/skills/codebase-intelligence/SKILL.md`.
  - **Opt-in by design** — nothing is written unless chosen. On a TTY, an interactive
    picker (`AGENTS.md` + `CLAUDE.md` preselected); non-interactively, those two by
    default. The global skill installs only with `--skill`.
  - `--agents <list>` to select explicitly, `--all` for every agent, `--yes` for
    non-interactive defaults, `--json` for machine-readable output.
  - Writes are idempotent — only content between the
    `codebase-intelligence:start`/`:end` markers is ever touched; existing user content
    is preserved.
- **`src/install/` module** — managed-block upsert engine, per-agent target registry,
  and shared block/skill content (single source of truth).
- **Registry skill** — `skills/codebase-intelligence/SKILL.md`, installable via
  `ags install codebase-intelligence` or `npx skills add`.

### Changed

- Docs updated for the new command: `README.md`, `docs/cli-reference.md`,
  `docs/architecture.md`, `llms.txt`, `llms-full.txt`.

## [2.3.0] - 2026

Baseline for this changelog. For release history prior to and including 2.3.0, see the
[git tags](https://github.com/bntvllnt/codebase-intelligence/tags) and commit history.

[Unreleased]: https://github.com/bntvllnt/codebase-intelligence/compare/v2.4.1...HEAD
[2.5.0-canary]: https://github.com/bntvllnt/codebase-intelligence/compare/v2.4.1...HEAD
[2.4.1]: https://github.com/bntvllnt/codebase-intelligence/compare/v2.4.0...v2.4.1
[2.4.0]: https://github.com/bntvllnt/codebase-intelligence/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/bntvllnt/codebase-intelligence/releases/tag/v2.3.0
