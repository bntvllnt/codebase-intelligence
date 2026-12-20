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

### Performance

- **The `codebase-intelligence` command starts faster on Node 22.8 and later.** The
  package `bin` is now `dist/bin.js`, a small entry that turns on Node's on-disk
  compile cache (`module.enableCompileCache()`) and then runs `dist/cli.js`. After the
  first run, Node reuses compiled code for the CLI and its dependencies instead of
  recompiling it. Output and exit codes are unchanged. On older Node versions the entry
  only loads the CLI. Setting `NODE_DISABLE_COMPILE_CACHE` (to any value) turns the
  cache off; `NODE_COMPILE_CACHE=<dir>` picks its directory. Node writes the cache when
  the process exits normally (including stdin EOF and Ctrl-C), not when it is killed
  with SIGTERM. `dist/cli.js` still works when run with `node`, without the cache.
- **Commands other than MCP mode no longer load the MCP SDK.** `src/cli.ts` imports
  the MCP server module only when it starts MCP mode, so `--version`, `--help`,
  `overview`, `health` and the other commands skip `@modelcontextprotocol/sdk` and its
  JSON Schema validator (about 80 fewer modules resolved). MCP mode is unchanged.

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
- **History stores no ref names, branch names, commit ids or patches, and needs no key for the
  default scope.** The scope of `--base` and `--changed-since` is stored as an identity:
  `{kind: default}` for `origin/main`, `{kind: relative, form}` for `HEAD`, `HEAD~N` and `HEAD^N`
  (normalized, so `HEAD^`, `HEAD~` and `@~1` are all `HEAD~1`; `HEAD^2` stays apart from
  `HEAD~2`), `{kind: commit, hash}` for a commit id (a hash of the full id, so an abbreviation
  and the full id are one scope) and `{kind: ref, hash}` for any other name, hashed (HMAC-SHA-256)
  under a random per-history key kept beside the file in `history.json.key` (mode `0600`, created
  atomically and only when a named ref is recorded, never inside `history.json`). A relative
  selector is compared as the selector, so `--base HEAD~1` is the same scope as HEAD moves and
  `HEAD~2` is a different one, and a history restored without its key stays comparable for the
  default base, `HEAD~N` and commit ids. If the key is missing or damaged a new one is created,
  `ci --history` prints a warning that names the cause, and that one run compares as a changed
  scope; cache `history.json.key` together with `history.json` to avoid it. Whole identities
  are compared; only the labels shown by `history` are shortened. `--diff-file` and
  `--changed-since` runs record a hash of the normalized per-file line ranges, so the same
  lines compare equal whatever the diff file is called.
- **Health depends on the churn it was measured with, and nothing else about git.** Churn reads
  `git log --all`, so `basis.offHead` is now a digest (`v1:` and 16 hex) of the per-file
  TypeScript churn that commits beyond HEAD add under the analyzed directory, taken from the same
  log with the same range and pathspec as churn itself (one shared definition,
  `src/parser/git-churn.ts`; churn counts and health are unchanged). Health is `not-comparable`
  when it changes: a TypeScript commit on another local branch, a fetch that advanced a remote
  branch with one, or a stash with a staged TypeScript change can no longer produce a false
  health trend. A remote-tracking or tag alias of HEAD (including the first tag or a release
  tag), a note, a docs-only commit, a TypeScript commit in another package of a monorepo and a
  stash with only non-TypeScript changes no longer invalidate comparability or the cached index.
  Ordinary HEAD progress stays comparable; merging a side branch, even by fast-forward, may not
  (conservative). The coarse ref buckets (`gitRefs`) are gone. If git changes between the digest
  and the churn read, or churn cannot be read in a Git repository, the entry records no digest
  with a reason (`gitProblem`) and health compares as `unknown`, never as a wrong score. Health
  no longer depends on the scope: `--all`, `--production`, `--new-only` and the diff filters
  give the same score and stay comparable.
- **Gates are compared on what their verdict is computed from.** `metrics.gates` is
  `not-comparable`, with a reason, when the baseline, effective scope, rule config, analysis
  config, analysis mode, tool version or line ranges changed, as well as the thresholds
  (`--fail-on`, max warnings, `--min-score`, `--max-new`). Health stays comparable where it was.
  A baseline set that is reordered or lists an id twice stays equivalent; an extra id that matches
  no finding still changes the baseline hash, so findings and gates are not comparable.
- **The history baseline hash is the baseline `ci` applied.** It is taken from the set of
  fingerprints `ci` held in memory (sorted, deduplicated, serialized as JSON), not from a second
  read of the file, so editing or replacing the file between `ci` and the snapshot cannot change
  it, `["a","b"]` and `["a\nb"]` differ, and order and duplicates do not matter. Raw baseline ids
  are never stored.
- **`ci --history` scores the churn it records.** A `--history` run reads the git state once
  before churn and once after, around a single churn read, and a cached index carries the digest
  it was built against; a cache hit with a different digest, or an index built without one (any
  run without `--history`), is re-indexed before it scores, so a cache hit can no longer record a
  health score of old refs next to the new ones. Runs without `--history` do no extra git work
  (no extra git call on a cold build, none on a cache hit) and use the cache exactly as before.
- **History locks are not judged by a pid from another pid namespace.** On Linux the lock records
  the pid namespace with the host, so a container that shares the history directory is treated
  like another host (taken over only after 10 minutes without a heartbeat) instead of being judged
  by a pid that may name a different process there.

- **Upgrading from earlier `history.json` files costs one run of "unknown" or "changed".** An
  entry that stored `gitRefs` buckets or a 16-hex `offHead`, or no digest, compares as health
  `unknown` once. An entry whose scope was stored as a keyed commit id, or as a hash of a named
  ref written by an earlier version, compares as a changed scope once (`findings` and `gates`
  not comparable). The first `ci --history` run on an index built without `--history`
  re-indexes once (the message says so). A lock file written by an earlier version on Linux reads
  as another host's lock, and a stale one is taken over after 10 minutes. Nothing is rewritten:
  old entries are kept as they are.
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
