---
name: codebase-intelligence
description: Query the codebase-intelligence CLI to understand TypeScript architecture, dependencies, blast radius, and risk before reading files. Use for any "how is this structured", "what breaks if I change X", "where is the complexity" question, for health, check, doctor and CI quality-gate tasks (health --min-score, ci), and to detect, install or upgrade this skill (skills status, skills install, skills upgrade).
metadata:
  version: "3.0.0-canary.0"
  content-sha256: "b10d952e0915f0e23ae5dc7ed63df74fa6315b0c04a822eb18b5220938b02321"
---

# Codebase Intelligence

`codebase-intelligence` turns a TypeScript codebase into a queryable graph of
architecture, dependencies, and risk metrics. **Prefer it over grep/read** when the
task is about structure, impact, or risk — it is faster and more accurate than
scanning files one by one.

## When to use

| Goal | Command |
|------|---------|
| First look / architecture | `codebase-intelligence overview <path>` |
| Risk & complexity ranking | `codebase-intelligence hotspots <path>` |
| Impact of changing a symbol | `codebase-intelligence impact <path> <symbol>` |
| File-level blast radius | `codebase-intelligence dependents <path> <file>` |
| Unused exports | `codebase-intelligence dead-exports <path>` |
| Keyword search | `codebase-intelligence search <path> <query>` |
| Rename planning | `codebase-intelligence rename <path> <old> <new>` |
| Module structure | `codebase-intelligence modules <path>` |

## Rules

- Run `overview` first to orient, then drill down (hotspots → file/symbol → impact).
- Always pass `--json` in automation/subagents for structured output.
- Use `impact`/`dependents` BEFORE editing to gauge blast radius.
- No global install? Prefix any command with `npx codebase-intelligence@canary`.
- Full reference: `codebase-intelligence --help`.

## Gates: read the evidence, not the exit code

Use `health` and `ci` for quality gates. A zero exit only means "no check failed".

- **Always pass the floor.** `codebase-intelligence health . --min-score <project floor> --json`
  and `codebase-intelligence ci . --min-score <project floor> --json`. Without the flag,
  `health` uses 70 and `ci` uses 0 (a zero floor always passes). The config key
  `thresholds.health.minScore` is not applied to either command.
- **Read the JSON.** Check `minScore` and `verdict` (on `ci`, under `health`; its top-level
  `verdict` and `gates[]` also matter), plus `feedback.signals`:
  `threshold-disabled`, `below-minimum`, `no-scored-files`, `static-coverage`, `partial-coverage`.
  `feedback.scoreGap` is the points still missing. Re-run with `feedback.recheckArgs`.
- **Report coverage by source.** `coverage.source` is `istanbul` (real statement coverage, read
  from `coverage/coverage-final.json` or `coverage/coverage.json`) or `static-tests` (a guess from
  test files). `coverage.measuredFiles` counts statement data; `coverage.estimatedFiles` counts
  guesses. Each file in `files[]` has its own `coverageSource`. Never call static numbers "coverage".
  A report that cannot be read falls back to `static-tests` and sets `coverage.warning`.
- **Exit 0 does not prove a rule ran.** A rule can be `off` in `codebase-intelligence.json`
  (`no-secrets` is off by default), have its findings suppressed, or not exist.
  `check` JSON: `summary.rules` counts only rules that produced findings;
  `summary.suppressed` and `suppressions` show what was hidden; `configPath` shows which
  config applied. `codebase-intelligence explain <rule-id> --json` returns `found` and
  `defaultSeverity`.

## Keep this skill current

- `codebase-intelligence skills status --json` shows each target as `missing`, `current`,
  `outdated`, `newer`, `customized`, `symlink`, or `blocked`, plus `managedBy`, `fixes` and
  `manualReview`.
- `fixes` are safe, non-destructive commands that work as printed from where you ran status, on
  a machine with only `npx` (`npx codebase-intelligence@canary skills …`): run them, do not invent
  paths. They only install a missing copy or upgrade an unedited one. None is built from what a
  skills lock says.
- `manualReview` lists what the CLI never changes and a person must resolve: links (dangling or
  looping, anywhere on the path, even `.claude` itself), a skills lock file (the Vercel skills
  CLI's `skills-lock.json` or `.skill-lock.json`) that is unreadable or malformed (no `skills` map,
  a link to a missing file, or two locks that both list this skill), and the source a lock records
  when no command may be built from it (any project `skills-lock.json`, a user lock whose source
  the skills CLI cannot act on), shown as quoted data. While a lock problem is listed, `fixes` is empty and
  writes are skipped. Show them to the user and stop: never delete, move, edit or replace a link,
  directory or lock file to clear one, never run `rm` for it, never add `--force` to get past it,
  and never build a command from a source a lock records (a repository wrote it).
- `outdated`: `npx codebase-intelligence@canary skills upgrade` (`codebase-intelligence skills
  upgrade` with a global install). `missing`: `skills install`.
- **Outdated means "the content differs from this CLI's", not "older".** The check compares
  content, not version stamps: a copy with the same content under another stamp (a repo
  checkout, a canary, a release) is `current`. An untouched copy with different content is
  `outdated` and `upgrade` aligns it with the CLI you ran, unless its version is provably
  higher: that is `newer` and is kept (never downgrade it without the user's say-so). Canary
  versions (`3.0.0-canary.<sha>`) have no order, so two canaries stay `outdated`. Run `@canary`
  for the newest.
- Edited copies (`customized`) are kept and links (`symlink`) are never written through.
  Never pass `--force` without the user's say-so.
- Installed with the Vercel skills CLI (`npx skills add`)? `status` shows `managedBy`. A project
  `skills-lock.json` is part of the repository, so it never yields a command: show its
  `manualReview` item to the user, and never run `npx skills update`, `install` or `sync` for it
  (not even when every copy is missing). Only the user's own lock can yield a command, the fixed
  `npx skills update codebase-intelligence --global --yes` in `fixes`, when `managedBy.updatable`
  is `true`; run that. Anything else is a `manualReview` item. `upgrade` leaves such installs alone, and
  `upgrade --force` rewrites the copy and leaves its lock file stale. Under the home directory both
  `skills-lock.json` and the global lock apply to a copy, whichever `--scope` you ran with.
- Scope is `project` by default: the repo root, or the given directory outside git. `--scope user`
  writes only `~/.agents/skills` (Codex) and `~/.claude/skills` (Claude Code). For other agents'
  user folders (Cursor, Gemini CLI, Copilot) use `npx skills add -g`.

## After upgrading the canary

A new canary can change scores and checks. Recheck, then compare with the previous run:

1. `codebase-intelligence --version` and `codebase-intelligence skills status --json`.
2. `codebase-intelligence doctor . --json` — read `status` and every `checks[]` entry
   with `level` other than `pass`.
3. `codebase-intelligence health . --min-score <project floor> --json` — compare `score`,
   `verdict`, `feedback.signals`, and `coverage.source`.
