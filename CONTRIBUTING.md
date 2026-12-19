# Contributing

Thanks for contributing to `codebase-intelligence`.

## Development setup

```bash
git clone https://github.com/bntvllnt/codebase-intelligence.git
cd codebase-intelligence
pnpm install
```

Useful commands:

```bash
pnpm dev
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

## Local gates and pre-push hook

Activate the repo-owned pre-push hook once per clone:

```bash
pnpm hooks:install     # sets repository-local core.hooksPath=.githooks
pnpm hooks:uninstall   # removes it and restores what was there before
```

Before a push it runs `typecheck`, `lint` and `test:unit` (the in-process unit
tests next to the source) in parallel, and prints every failure at once. The
full suite, coverage and the health gate stay in CI.

- **Skip it once:** `git push --no-verify`.
- **Existing hooks are kept.** A `pre-push` already in `.git/hooks`, or in a
  `core.hooksPath` you had set (repo or global), runs first and can still block
  the push. Other hook types in that directory stop running while the hook is
  installed; the installer lists them and uninstall brings them back.
- **It checks your working tree**, not the pushed commit. Commit or stash
  local edits first. Deleting a remote branch skips the checks.
- `core.hooksPath` is stored in the shared repository config, so it applies to
  every worktree of the clone. It is relative, so a checkout without
  `.githooks/` (an older branch, or another worktree on one) runs no hooks at
  all, not even the previous `pre-push`. Run `pnpm hooks:uninstall` first if
  you need your earlier hooks while working on such a branch.

Gate commands and what they cost. Local numbers come from a busy shared host
(load average 17 to 23 on 12 cores), so expect them to be faster on an idle
machine; CI numbers are medians of the last five successful `main` runs.

| Command | Local | CI |
| --- | --- | --- |
| `pnpm typecheck` | 5 to 6 s warm, 16 s first run | 4 s |
| `pnpm lint` | 37 s | 9 s |
| `pnpm build` | 12 s | 3 s |
| `pnpm test:unit` | 28 to 45 s | in the test shards |
| pre-push hook (parallel) | 51 s first push, 40 s next | n/a |
| `pnpm test` (full suite) | not measured | 24 to 42 s per shard, 4 shards per Node version |

### Coverage

Every executable source file must reach at least 98% coverage, separately for
statements, branches, functions and lines (the target is 100%). Executable
source is `src/**/*.ts`, the test helpers under `tests/` and `tools/**/*.mjs`.
Only test files and the two fixture directories are excluded. A source file no
test loads still counts, at 0%. The scope and the floor live in
`tools/coverage-scope.json`, which both `vitest.config.ts` and the validator
read.

```bash
pnpm test:coverage    # build, run the full suite (e2e included) with coverage,
                      # record the commit in coverage/coverage-meta.json, validate
pnpm coverage:check   # validate the existing coverage/ again, without rerunning tests
```

`coverage:check` (`tools/check-coverage.mjs`) prints the four totals, every file
below 100% with its uncovered lines, worst first, and what is not measured. It
exits 1 when the evidence is:

- **missing**: `coverage-final.json`, `coverage-summary.json` or
  `coverage-meta.json` absent, empty or not valid JSON;
- **incomplete**: an executable file is absent from the coverage data;
- **stale**: the recorded commit is not `HEAD`, or a covered path no longer
  exists or is outside the scope;
- **below the floor** for any of the four metrics.

Not measured, and listed by the validator instead: type-only files (zero
executable statements), fixtures, `**/*.test.ts`, generated output (`dist/`,
`coverage/`), shell scripts (Istanbul cannot read them; each has a behavior
suite `scripts/test-<name>.sh`, run by `pnpm test:scripts` or the privacy-guard
workflow), and tool config (`eslint.config.js`, `vitest.config.ts`). Spawned
processes are not measured either, so a CLI or MCP path only counts when an
in-process test reaches it; the e2e tests assert behavior, not coverage.

In CI the Node 24 test shards each write a vitest blob report with their share
of the coverage, and the `Coverage` job merges the four, records the commit,
runs the validator and uploads `coverage/`. The suite is not run a second time.
Every job checks out the PR head commit, not the merge commit, so tests,
coverage and the health gate all describe the same commit.

Health gate (needs coverage first, refuses coverage recorded for another
commit, scores the committed tree in a clean copy of its history; floor 90):

```bash
pnpm test:coverage && pnpm health:gate
```

Lint also enforces the architecture zones from `codebase-intelligence.json`
(for example the analyzer must not import the parser) and size ratchets
(`LIMITS` at the top of `eslint.config.js`).

## Workflow

- Create a feature branch from `main`
- Keep changes focused and atomic
- Prefer one concern per pull request
- Open a PR early if you want feedback on scope

## Commit conventions

This repository uses conventional-style commit subjects.

Examples:
- `feat: add module-depth CLI command`
- `fix: normalize Windows paths in MCP handlers`
- `docs: clarify MCP setup`
- `test: add regression coverage for dead exports`

The release workflow generates changelog sections from commit prefixes, so prefer:
- `feat:` for user-visible features
- `fix:` for user-visible fixes
- `docs:` / `test:` / `chore:` for non-feature work

## Testing expectations

Before opening a PR, run:

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

Testing guidance:
- prefer real integration coverage over isolated mocking
- add regression tests for bug fixes
- update docs when CLI, MCP, or metrics behavior changes

## Pull requests

Please include:
- what changed
- why it changed
- any CLI or MCP surface changes
- validation performed

If your change affects users, update the relevant docs in `docs/` and `README.md`.

## Security

Do not open public issues for suspected vulnerabilities.
See [SECURITY.md](SECURITY.md).

## Code of conduct

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
