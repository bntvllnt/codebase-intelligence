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
  every worktree of the clone.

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

Health gate (needs coverage first, scores the committed tree in a clean copy of
its history; floor 90):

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
