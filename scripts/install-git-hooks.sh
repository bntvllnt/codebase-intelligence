#!/usr/bin/env bash
#
# install-git-hooks.sh — activate the repo-owned hooks in .githooks/ for this
# clone by setting repository-local core.hooksPath (never --global).
#
# Hooks that were active before are not dropped: the previous hooks directory
# (a configured core.hooksPath, else .git/hooks) is recorded in git config, and
# .githooks/pre-push runs its pre-push hook first. Other hook types in that
# directory stop running while this is installed; they are listed when you
# install. Uninstall restores the previous setting.
#
# Usage: install-git-hooks.sh [--uninstall]
#
# core.hooksPath lives in the shared repository config, so it applies to every
# worktree of this clone. It is relative: a checkout without .githooks/ (an
# older branch) runs no hooks at all, including the previous pre-push.
# Bypass the hook once with: git push --no-verify
#
# Exit codes: 0 success, 2 misuse.

set -euo pipefail

HOOKS_DIR=".githooks"
MODE=install
case "${1:-}" in
  "") ;;
  --uninstall) MODE=uninstall ;;
  *) echo "usage: install-git-hooks.sh [--uninstall]" >&2; exit 2 ;;
esac

ROOT="$(git rev-parse --show-toplevel)" || exit 2
cd "$ROOT"

abs_dir() {
  (cd "$1" 2>/dev/null && pwd -P) || true
}

clear_recorded_state() {
  git config --local --unset cbi.prevHooksPath || true
  git config --local --unset cbi.prevLocalHooksPath || true
}

if [[ "$MODE" == uninstall ]]; then
  current="$(git config --local --get core.hooksPath || true)"
  if [[ "$current" != "$HOOKS_DIR" ]]; then
    echo "hooks are not installed here (core.hooksPath is '${current:-unset}'); nothing to do"
    clear_recorded_state
    exit 0
  fi
  previous_local="$(git config --local --get cbi.prevLocalHooksPath || true)"
  if [[ -n "$previous_local" ]]; then
    git config --local core.hooksPath "$previous_local"
    echo "restored core.hooksPath=$previous_local"
  else
    git config --local --unset core.hooksPath
    echo "removed repository-local core.hooksPath"
  fi
  clear_recorded_state
  exit 0
fi

own_dir="$(abs_dir "$ROOT/$HOOKS_DIR")"
if [[ -z "$own_dir" || ! -f "$ROOT/$HOOKS_DIR/pre-push" ]]; then
  echo "error: $HOOKS_DIR/pre-push is missing; run this from a checkout that has it" >&2
  exit 2
fi

effective="$(git config --type=path --get core.hooksPath || true)"
if [[ -n "$effective" && "$effective" != /* ]]; then
  effective="$ROOT/$effective"
fi
if [[ -n "$effective" && "$(abs_dir "$effective")" == "$own_dir" ]]; then
  chmod +x "$ROOT/$HOOKS_DIR/pre-push"
  echo "hooks already installed (core.hooksPath=$HOOKS_DIR)"
  exit 0
fi

if [[ -n "$effective" ]]; then
  previous_dir="$effective"
else
  previous_dir="$(abs_dir "$(git rev-parse --git-common-dir)/hooks")"
fi

clear_recorded_state
if [[ -n "$effective" ]]; then
  git config --local cbi.prevHooksPath "$previous_dir"
  previous_local="$(git config --local --get core.hooksPath || true)"
  if [[ -n "$previous_local" ]]; then
    git config --local cbi.prevLocalHooksPath "$previous_local"
  fi
fi

chmod +x "$ROOT/$HOOKS_DIR/pre-push"
git config --local core.hooksPath "$HOOKS_DIR"
echo "installed: core.hooksPath=$HOOKS_DIR (this clone only)"

if [[ -x "$previous_dir/pre-push" ]]; then
  echo "chaining: $previous_dir/pre-push runs before the repo checks"
fi

others=()
if [[ -d "$previous_dir" ]]; then
  for hook in "$previous_dir"/*; do
    name="$(basename "$hook")"
    if [[ -f "$hook" && -x "$hook" && "$name" != pre-push && "$name" != *.sample ]]; then
      others+=("$name")
    fi
  done
fi
if [[ ${#others[@]} -gt 0 ]]; then
  echo "warning: these hooks in $previous_dir no longer run while installed: ${others[*]}" >&2
  echo "         run 'pnpm hooks:uninstall' to get them back" >&2
fi
echo "skip once with: git push --no-verify   |   remove with: pnpm hooks:uninstall"
