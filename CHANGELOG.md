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

- **Validation messages use Zod 4 wording.** Field paths, exit codes and MCP `isError` are unchanged for ordinary inputs; for example `limit: Expected number, received string` is now `limit: Invalid input: expected number, received string`.
- **Non-finite and unsafe numbers are rejected.** Numeric options and MCP arguments now refuse `Infinity`, `-Infinity` and integers beyond ±(2^53−1): `forces --cohesion Infinity` or `hotspots --limit 99999999999999999999` exit 2 with a usage error (MCP returns `isError`), where they were accepted before.
- **MCP `tools/list` input schemas** list required arguments under `required`, give integer arguments `maximum: 9007199254740991`, and use `additionalProperties: {}`.
- **Extra positional arguments are still ignored** under Commander 13, which rejects them by default. The `ci` and `init` help descriptions wrap at a different word.

### Added

- **The agent skill now ships in the package and the CLI manages it.**
  `skills/codebase-intelligence/SKILL.md` is the single copy (the embedded duplicate
  is gone) and is in the npm `files`. New `skills status|install|upgrade` (with `--json`,
  `--scope project|user`, `--agents agents,claude`) detects missing, current, outdated,
  customized, symlinked and blocked skills in `.agents/skills` and `.claude/skills`, never
  overwrites edited files without `--force`, and never writes through a link: every directory
  on the way to `SKILL.md` is checked, links (including symlinked or dangling parents) are
  reported and skipped, and replacements are written to a temp file and renamed. `doctor`
  gains an `agent.skill` check, and `init --skill` uses the same engine.
  - The scope is `project` unless you pass `--scope user`; outside a Git repository the path
    you give is the project root, so a non-Git directory is never silently written to the
    home directory. User scope writes only `~/.agents/skills` (Codex) and `~/.claude/skills`
    (Claude Code).
  - "Outdated" means an untouched copy's content differs from the CLI you run, in either
    direction, so a stable and a canary build can each align an untouched copy. The same
    content under another version stamp is `current`, so a copy the Vercel `skills` CLI
    installed from the repository is not flagged by a release build. Edited copies stay
    `customized`; copies written by earlier releases are recognised and upgraded.
  - A copy whose version is provably higher than the CLI's (a higher `x.y.z`, or the release
    of the same `x.y.z` as a canary) reports `newer`: no `doctor` warning, and `upgrade` keeps
    it unless `--force`, so teammates on different CLI versions do not flip a committed file.
    Two canaries carry commit SHAs, have no order, and stay `outdated`.
  - Installs made with the Vercel `skills` CLI are detected from its lock files
    (`skills-lock.json`, `~/.agents/.skill-lock.json`, `$XDG_STATE_HOME/skills/.skill-lock.json`),
    reported as `managedBy`, and left alone; `status` prints the `npx skills …` command only
    for an outdated copy the user lock owns (see below), and only `upgrade --force` rewrites them.
  - Which locks apply follows the directory of the copy, not the scope: under the home
    directory (compared by real path) every command, in either scope, reads
    `<home>/skills-lock.json`, the user lock the skills CLI reads in this environment and the
    default `~/.agents/.skill-lock.json`, so a project rooted at `HOME` and the global install
    protect each other's copies in `status`, `install`, `upgrade`, `init --skill` and `doctor`,
    even when `XDG_STATE_HOME` hides the default lock from the skills CLI. A path that reaches the
    same file as another (a link, or a hard link) counts once. A project rooted elsewhere reads
    its own lock only.
  - A user lock that lists the skill but is not the one the skills CLI reads is `managedBy`
    with no command: `fixes` is empty and `manualReview` says to run the skills CLI with
    `XDG_STATE_HOME` unset. A relative `XDG_STATE_HOME` is ambiguous (the XDG rule calls it
    invalid, the skills CLI reads it from its own folder), so a user lock that lists the skill
    behind it is reported as `lockProblem` and nothing is written.
  - Locks fail closed: only a missing lock means "not managed". A lock that cannot be read, is
    not valid JSON or a JSON object, has no `skills` map (`{"version":2}`, `{}`), is a link to a
    file that does not exist, or lists the skill as something other than an object, and two
    locks that both list the skill, are reported as `lockProblem`; `install` and `upgrade` skip
    every write, `fixes` is empty, the problem is the first `manualReview` entry, and only
    `upgrade --force` overrides it. A valid empty map, other skills only and a missing file
    stay "not managed".
  - No printed command is built from what a lock says, and nothing is run on the strength of a
    repository file. A project `skills-lock.json` is part of the repository, so an install it owns
    always gets a `manualReview` item that shows the recorded source as quoted data, never
    `npx skills update`, `install` or `sync`, even when every copy is missing and whichever scope
    you ran in. The user lock is the person's own: when it is the lock the skills CLI reads and
    records a `github`, `gitlab` or `git` source with a `skillPath` (`managedBy.updatable`),
    an outdated copy gets the fixed `npx skills update codebase-intelligence --global --yes`. A
    `local` or `node_modules` source, a `well-known` or `download` source, a source without
    `skillPath`, a missing copy and a lock the skills CLI does not read stay a `manualReview`
    item. An unmanaged copy keeps the ordinary `skills install|upgrade` command.
  - Text a repository controls is shown as quoted data. In the text output of `skills`,
    `init --skill` and `doctor`, a link destination, a lock's recorded source and the version a
    copy carries are each printed as one JSON string literal, cut at 200 characters, with
    terminal-active characters (escape sequences, line and paragraph separators, bidirectional
    controls, the byte order mark) written as `\uXXXX`. A hostile link target can no longer start a
    forged `Fix:` or `Review:` line, set the window title or reorder the text around it. On top of
    that, every printed line of `skills`, `init` and `doctor` text writes control, bidirectional
    and invisible characters (soft hyphen, zero-width, invisible operators, tag characters) as
    `\uXXXX`, so a project folder whose name holds a newline and `Fix: …` cannot forge a line
    either; ordinary paths print unchanged. A repair command that would have to name such a
    folder is not printed (it would name another folder once escaped): `manualReview` says to run
    `skills status` from the folder itself, where the command needs no path. `--json` keeps the
    raw value.
  - `doctor` offers to install missing skill copies only when no copy is outdated and no link is
    dangling or looping. Such an install left the warning in place, so the fix is then the manual
    review, or the upgrade command when one can be printed.
  - `init --skill` no longer says `unchanged` for a copy it left alone: an edited, newer, linked
    or skills-CLI-owned copy (or an unreadable skills lock) is `skipped` with the reason, in text
    and in `--json` (`skill.action`, `skill.reason`). A refused write is `failed`, with its
    error as the reason, and exits 1.
  - A write that fails (a read-only `.claude` folder, a full disk) no longer aborts `skills
    install|upgrade` with no output: every target is attempted and reported, the failed one as
    `action: "failed"` with its `error`, `--json` still prints the object, and the exit code is 1.
  - `skills status --json` gains `managedBy`, `fixes[]`, `manualReview[]` and a per-target
    `entry`. Every recommended fix (`status`, `doctor`) is a safe, non-destructive command that
    runs as printed for the real scope, agents and path on a machine with only `npx`
    (`npx codebase-intelligence@canary skills install|upgrade …`). No fix removes anything: a
    dangling link, or one that loops back on itself (new entry kind `symlink-loop`), anywhere on
    the path, including `.claude`, is listed in `manualReview` and in `doctor`'s evidence for a
    person to resolve, and `SKILL.md` tells agents to show them to the user and stop.
  - The canary publish flow stamps the skill with the canary version, and the package-contents
    check fails when `SKILL.md` is missing. The generated agent block now points to
    `npx codebase-intelligence@canary`.
  - The skill also tells agents to pass an explicit `--min-score` to `health` and `ci`, read
    `feedback.signals`, report static versus Istanbul coverage separately, and not infer rule
    coverage from exit 0.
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
