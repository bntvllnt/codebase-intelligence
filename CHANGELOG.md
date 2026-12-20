# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **Literal dynamic imports now create dependency edges and consume exports.** `import("./x.js")`, `await import("./x.js")` and the template-literal form are resolved like static specifiers (aliases, `.js` → `.ts`, index files) and add a file edge marked `isDynamic` in `file` output. A module loaded only through a literal `import()` is no longer isolated, appears in `dependents`, and the exports that the `import()` consumer reads are no longer reported by `dead-exports`.
  - Destructuring (`const { a, b: c } = await import(…)`), member access (`(await import(…)).a`) and `.then` callbacks consume only the names they use; an unused export of the same module is still reported dead.
  - A namespace that escapes analysis (passed, returned, spread, stored, aliased, exported, `Promise.all`) consumes every export of the target and of what it re-exports with `export *` instead of being guessed at. The same fallback applies to a regular-function `.then` handler that reads implicit `arguments`, a rest or array-pattern handler parameter, and a handler that is not an inline function. This can keep a really dead export alive. What remains unmodelled and can still be wrong is listed in `docs/architecture.md` (modules reached only through `import(expr)`, `require()` or type-position `import("x").T`; `eval`, `new Function` and `with`; a type-position `typeof m.x` counts as a use).
  - `then()` without a handler (or with `undefined`, `null`, `true`, `false`, a literal), `then(undefined, onRejected)`, `catch()` and `finally()` hand the module on unchanged, so `const { a } = await import(…).then()` consumes `a` instead of nothing. The erased TypeScript `this` parameter of a `.then(function (this: void, m) { … })` handler is skipped, so `m` is the namespace. A parenthesized specifier such as `import(("./x.js"))` creates its edge.
  - A namespace variable is resolved by binding, not by name. A same-named parameter, local, `catch` variable or `for` variable in another scope, and same-named properties, members and labels, no longer count as uses, so they cannot hide a dead export.
  - A `let` or `const` declared in a `for`, `for…in` or `for…of` head (`for (const m = await import(…);;) { m.used }`) belongs to that loop and no longer shadows its own uses. A `var` in a function body is not visible in that function's parameter default expressions, so `function f(g = () => m.used) { var m = … }` still reads the outer `m`.
  - A computed member name is evaluated in the enclosing scope, not in the member's own scope. `const obj = { [m.used](m: number) { … } }`, the class, getter, setter, static and generator forms, and the decorators of a method or of one of its parameters no longer treat a same-named parameter or body `var` as shadowing the namespace, so `used` is no longer reported dead. The reverse is fixed too: a body `var` is no longer credited with reads in its method's computed name or in a parameter default, so those reads cannot hide a dead export.
  - A `.then` handler spelled `undefined` is ignored only when it is the global. When a parameter, variable or import named `undefined` is in scope, it is an unknown handler and every export counts as used.
  - A regular-function `.then` handler that reads implicit `arguments` in the computed name or a decorator of a nested method, accessor or class member (`function () { const o = { [arguments[0].used]() {} } }`) consumes every export. These parts are evaluated in the handler's scope, so they read the handler's `arguments`; the parameters, defaults and body of a nested regular function keep their own `arguments` and do not.
  - Parentheses and type assertions around a use of the namespace (`m!`, `m as T`, `<T>m`, `m satisfies T`) are looked through, so `.catch(…).then((m) => m!.used)` consumes only `used` and the unused export is reported dead. `then(false)` and `then(true)` pass the module on like `then(null)`.
  - A dynamic edge can close a circular dependency, and `overview`, `modules`, the workspace cycle facts and the `no-circular-deps` rule of `check` and `ci` report it like a static one. Cycle detection and scoring are unchanged.
  - Edges, metrics and `file` output for code without `import()` are unchanged. The persisted-index schema version is bumped, so cached indexes built without dynamic edges are rebuilt.
  - Not covered yet: non-literal `import(expr)`, `require()`, type-position `import("x").T`.

### Security

- Upgrade all dependencies to the newest versions allowed by the 7-day minimum release age; `pnpm audit` and `pnpm audit --prod` report no known vulnerabilities.
  - Runtime: `zod` 4.6.7 (GHSA-mrhx-c7xc-m3w5 has no 3.x fix), `commander` 13.1.0, `graphology` 0.26.0, `typescript` ^5.9.3; transitive `cross-spawn` 7.1.2 (three advisories reached through `@modelcontextprotocol/sdk`).
  - Dev: Vitest and `@vitest/coverage-v8` 5.1.2, `vite` 8.4.2 (GHSA-p4f5-76q4-ffq7), ESLint 10.17.0, `typescript-eslint` 8.75.0, `tsx` 4.23.16.
  - All `pnpm.overrides` are removed: a fresh resolution without them is audit-clean, and the `vite` override held the critical advisory in place.
  - Held: `typescript` 6/7 (6 changes `search` scores; 7 has no JavaScript compiler API), `commander` 14+ (requires Node 20+, while `engines.node` is `>=18`), `@types/node` 23+ (kept at the oldest tested runtime).

### Changed

- **`ci.tolerance` is deprecated, not removed.** It is valid in 2.5.0 and in `schema.json`, so it
  still loads (a number, `0` or more) and still does nothing: a percent tolerance has never been
  enforced. Each command prints one warning on stderr, once per process, that it has no effect and
  that `ci.maxNew` is an absolute count of new findings. JSON on stdout, MCP stdio framing and exit
  codes are unchanged. `schema.json` marks it `deprecated`.
  - *Migration:* delete the key, or use `ci.maxNew` for an allowance. Nothing converts a percent.
  - A negative or non-numeric value is invalid, as `schema.json` always said (`minimum: 0`): the
    command exits 2 with `ci.tolerance`. Earlier code accepted a negative number and ignored it.
    *Migration:* a negative `ci.tolerance` never did anything, so delete the key. Every command that
    loads the config now rejects it, with the exit codes listed under Validation below.
- **`health` and the MCP `get_health_score` tool validate the whole config.** Before, `health` never
  read the config, so a broken file went unnoticed. Now an invalid value anywhere in it (an unknown
  key, a bad rule, a bad `ci` value) makes `health` exit 2 with the field path, and
  `get_health_score` return an error. `health` checks the config before it loads the graph, so a
  bad config indexes nothing.
  - *Migration:* fix the field named in the error. `health` has no `--config` flag; it finds the
    file the usual way.
- **`ci.gate` is shared with `check` and now applies to `ci`.** `check` always read it; `ci` ignored
  it and gated only on new findings. With `ci.gate: "all"`, `ci` now gates on every finding.
  `--new-only` and `--all` still win over the config.
  - *Migration:* if a config sets `ci.gate: "all"` for `check` and a `ci` step relied on new-only,
    add `--new-only` to that step.
- **Baseline files are validated strictly, and `baseline: ""` is an error.** A baseline is one of: an
  array of fingerprints, `{ "fingerprints": [...] }`, or `{ "findings": [{ "fingerprint": ... }] }`
  (`check --format json` output works as is; extra fields are ignored). The path is read relative to
  the analyzed directory and must be an existing regular file. Every fingerprint must be a string
  with at least one non-blank character; its format is not checked. One invalid entry rejects the
  whole file with exit 2 and its location (`fingerprints[1]`, `findings[0].fingerprint`). An empty
  list is valid and matches nothing.
  - *Migration:* remove or fix any bad entry. `baseline: ""` was accepted and ignored; delete the key
    or point it at a file. Run `check --format json > baseline.json` to make a valid one.
- **Gate precedence** is flag, then the command's key, then the shared key, then the default:
  `--min-score`, `ci.minScore`, `thresholds.health.minScore`, then `health` 70 or `ci` 0.
- **Validation messages use Zod 4 wording.** Field paths, exit codes and MCP `isError` are unchanged for ordinary inputs; for example `limit: Expected number, received string` is now `limit: Invalid input: expected number, received string`.
- **Non-finite and unsafe numbers are rejected.** Numeric options and MCP arguments now refuse `Infinity`, `-Infinity` and integers beyond ±(2^53−1): `forces --cohesion Infinity` or `hotspots --limit 99999999999999999999` exit 2 with a usage error (MCP returns `isError`), where they were accepted before.
- **MCP `tools/list` input schemas** list required arguments under `required`, give integer arguments `maximum: 9007199254740991`, and use `additionalProperties: {}`.
- **Extra positional arguments are still ignored** under Commander 13, which rejects them by default. The `ci` and `init` help descriptions wrap at a different word.

### Added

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

- **Configured gates are honoured, or rejected, instead of being silently skipped.**
  `schema.json` documented gates that the config accepted and no code read, so a run
  reported PASS where the config said FAIL: this repository's own
  `thresholds.health.minScore: 80` let `ci` pass at a health score below 80, and
  `{"ci":{"minScore":99,"maxNew":0}}` passed with 169 warnings. Every setting now uses
  the first value that is set: the flag, then the command's own config key, then the
  shared key, then the default.
  - `ci` health minimum: `--min-score`, `ci.minScore`, `thresholds.health.minScore`,
    default 0. `health`: `--min-score`, `thresholds.health.minScore`, default 70.
  - `ci` max new findings: `--max-new`, then `ci.maxNew`. Baseline: `--baseline`, then
    `baseline`. Mode: `--all` or `--new-only`, then `ci.gate`. Base ref: `--base`, then
    `ci.base`, then `origin/main`. The last two were overridden by the `ci` command and
    never reached the check.
  - **Visibility:** JSON gates carry `threshold` and `thresholdSource` (`flag`,
    `config:ci.minScore`, `config:thresholds.health.minScore`, `config:ci.maxNew` or
    `default`); `health` and `get_health_score` report `minScoreSource`;
    `baseline.source` names the baseline. Compact, text and markdown output name the
    config key when the config set a limit. Output for a flag or the default is unchanged.
  - **Breaking for configs that were being ignored:** a project that sets one of these keys now
    gets the gate it asked for. Projects with no settings keep the same scores, verdicts
    and exit codes (`health` 70, `ci` 0). A value that 2.5.0 accepted and never read is now an
    error on every command that loads the config, not only on the command that uses the key:
    `thresholds.health.minScore` or `ci.minScore` outside 0 to 100, `ci.maxNew` that is negative
    or not a whole number, `baseline: ""`, and a negative `ci.tolerance`. Those configs used to
    load with exit 0. `ci`, `check` and `health` now exit 2, `boundaries` and `doctor` exit 1, and
    the MCP tools `check`, `check_boundaries` and `get_health_score` return an error.
    *Migration:* correct or delete the key the error names.
  - **Validation:** config values follow the flag rules: `minScore` is a number from 0 to
    100 (fractions allowed, as the flag already allowed; `schema.json` said integer),
    `maxNew` a non-negative integer, `baseline` a non-empty path. The message names the key and
    says what is allowed ("expected a non-negative integer"); it never repeats the value. The
    exit code depends on the command:
    - `ci`, `check` and `health` exit 2 with nothing on stdout. They read the config before they
      load the graph, and `ci` also reads the selected baseline first, so nothing is indexed,
      reported or recorded.
    - `boundaries` and `doctor` exit 1, as they do for other failures.
    - MCP `check`, `check_boundaries` and `get_health_score` return `isError`. `get_health_score`
      fails on a bad value anywhere in the config, even with an explicit `minScore` argument.
  - **`ci.tolerance` stays valid and is deprecated** (see Changed). It was documented as a
    percent growth allowance and never read; percent of what, and net or new growth, has no
    single safe meaning next to a baseline, so it still does nothing.
  - **`--baseline <missing file>` and a config `baseline` pointing at a missing, unreadable,
    non-JSON, wrongly shaped or partly invalid file now exit 2** instead of acting like an empty
    baseline, hiding an invalid entry, or crashing with exit 3. A baseline such as
    `{"fingerprints":[<real fingerprint>,123]}` used to report PASS with the finding ignored. `ci --comment <other than markdown>` and `ci --all --new-only` exit 2
    instead of being silently ignored.
  - `get_health_score` applies `thresholds.health.minScore` from the project config. Tool
    names and parameters are unchanged.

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
