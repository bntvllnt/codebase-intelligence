#!/usr/bin/env bash
#
# test-install-git-hooks.sh — install, chain, block, bypass and uninstall paths
# of install-git-hooks.sh and .githooks/pre-push, using real git against a
# disposable bare remote. The throwaway project defines typecheck, lint and
# test:unit scripts that fail when a FAIL_<NAME> marker file exists, so the
# hook's orchestration is exercised without running the real toolchain.

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

export GIT_CONFIG_GLOBAL="$TMP/global.gitconfig"
export GIT_CONFIG_NOSYSTEM=1
: > "$GIT_CONFIG_GLOBAL"

WORK="$TMP/work"
REMOTE="$TMP/remote.git"
failures=0
LAST_OUTPUT=""
LAST_STATUS=0

pass() { printf 'OK    %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1" >&2; failures=$((failures + 1)); }

assert_eq() {
  if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1: expected '$3', got '$2'"; fi
}

assert_contains() {
  if grep -qF -- "$3" <<< "$2"; then pass "$1"; else fail "$1: output lacks '$3'"$'\n'"$2"; fi
}

git_work() { git -C "$WORK" "$@"; }

run_in_work() {
  LAST_OUTPUT="$(cd "$WORK" && "$@" 2>&1)"
  LAST_STATUS=$?
}

remote_head() {
  git -C "$REMOTE" rev-parse --verify -q refs/heads/main || echo none
}

commit_change() {
  printf '%s\n' "$1" >> "$WORK/file.txt"
  git_work add -A
  git_work commit -q -m "$1"
}

setup_repo() {
  rm -rf "$WORK" "$REMOTE"
  git init -q --bare "$REMOTE"
  git init -q "$WORK"
  git_work symbolic-ref HEAD refs/heads/main
  git_work config user.email test@example.invalid
  git_work config user.name test
  git_work config commit.gpgsign false
  mkdir -p "$WORK/.githooks" "$WORK/scripts" "$WORK/node_modules"
  cp "$ROOT/.githooks/pre-push" "$WORK/.githooks/pre-push"
  cp "$ROOT/scripts/install-git-hooks.sh" "$WORK/scripts/install-git-hooks.sh"
  chmod +x "$WORK/.githooks/pre-push"
  cat > "$WORK/package.json" <<'JSON'
{
  "name": "hook-fixture",
  "private": true,
  "scripts": {
    "typecheck": "test ! -f FAIL_TYPECHECK",
    "lint": "test ! -f FAIL_LINT",
    "test:unit": "test ! -f FAIL_UNIT"
  }
}
JSON
  printf 'node_modules/\n' > "$WORK/.gitignore"
  git_work add -A
  git_work commit -q -m "initial"
  git_work remote add origin "$REMOTE"
  git_work push -q origin main
}

install_hooks() { run_in_work bash scripts/install-git-hooks.sh "$@"; }

push_main() { run_in_work git push origin main "$@"; }

echo "== install"
setup_repo
install_hooks
assert_eq "install exits 0" "$LAST_STATUS" "0"
assert_eq "core.hooksPath is repo-local .githooks" "$(git_work config --local --get core.hooksPath)" ".githooks"
assert_eq "global config is untouched" "$(wc -c < "$GIT_CONFIG_GLOBAL" | tr -d ' ')" "0"
install_hooks
assert_contains "second install is a no-op" "$LAST_OUTPUT" "already installed"

echo "== passing push"
commit_change "passing change"
push_main
assert_eq "push exits 0 when checks pass" "$LAST_STATUS" "0"
assert_eq "remote received the commit" "$(remote_head)" "$(git_work rev-parse HEAD)"

echo "== blocked pushes"
for check in TYPECHECK LINT UNIT; do
  before="$(remote_head)"
  touch "$WORK/FAIL_$check"
  commit_change "deliberate $check failure"
  push_main
  if [[ "$LAST_STATUS" != "0" ]]; then pass "push blocked on $check failure (exit $LAST_STATUS)"; else fail "push was not blocked on $check failure"; fi
  assert_eq "remote ref unchanged after $check failure" "$(remote_head)" "$before"
  git_work reset -q --hard HEAD~1
done

echo "== every failure is reported in one run"
before="$(remote_head)"
touch "$WORK/FAIL_TYPECHECK" "$WORK/FAIL_LINT"
commit_change "two failures"
push_main
assert_contains "typecheck failure is reported" "$LAST_OUTPUT" "typecheck FAILED"
assert_contains "lint failure is reported" "$LAST_OUTPUT" "lint FAILED"
assert_contains "passing check is reported" "$LAST_OUTPUT" "unit tests ok"
assert_eq "remote ref unchanged after two failures" "$(remote_head)" "$before"
git_work reset -q --hard HEAD~1

echo "== --no-verify escape hatch"
touch "$WORK/FAIL_LINT"
commit_change "failing but bypassed"
push_main --no-verify
assert_eq "--no-verify pushes despite a failing check" "$LAST_STATUS" "0"
assert_eq "remote has the bypassed commit" "$(remote_head)" "$(git_work rev-parse HEAD)"
git_work rm -q -f FAIL_LINT
git_work commit -q -m "fix lint"
push_main
assert_eq "push passes again once fixed" "$LAST_STATUS" "0"

echo "== delete-only push skips checks"
git_work push -q origin main:refs/heads/scratch --no-verify
touch "$WORK/FAIL_TYPECHECK"
run_in_work git push origin :scratch
assert_eq "deleting a remote branch is not blocked" "$LAST_STATUS" "0"
rm -f "$WORK/FAIL_TYPECHECK"

echo "== uninstall"
install_hooks --uninstall
assert_eq "uninstall exits 0" "$LAST_STATUS" "0"
assert_eq "core.hooksPath removed" "$(git_work config --local --get core.hooksPath || echo unset)" "unset"
touch "$WORK/FAIL_TYPECHECK"
commit_change "no hook installed"
push_main
assert_eq "push is unchecked after uninstall" "$LAST_STATUS" "0"
rm -f "$WORK/FAIL_TYPECHECK"

echo "== chaining the default .git/hooks/pre-push"
setup_repo
cat > "$WORK/.git/hooks/pre-push" <<'HOOK'
#!/bin/sh
cat > /dev/null
echo ran > "$(git rev-parse --show-toplevel)/CHAINED_DEFAULT"
exit 0
HOOK
chmod +x "$WORK/.git/hooks/pre-push"
printf '#!/bin/sh\nexit 0\n' > "$WORK/.git/hooks/pre-commit"
chmod +x "$WORK/.git/hooks/pre-commit"
install_hooks
assert_contains "install announces the chained hook" "$LAST_OUTPUT" "chaining:"
assert_contains "install warns about hooks that stop running" "$LAST_OUTPUT" "pre-commit"
commit_change "chain default"
push_main
assert_eq "chained push succeeds" "$LAST_STATUS" "0"
assert_eq "previous hook ran" "$(cat "$WORK/CHAINED_DEFAULT" 2>/dev/null || echo missing)" "ran"
rm -f "$WORK/CHAINED_DEFAULT"
printf '#!/bin/sh\necho blocked-by-previous >&2\nexit 1\n' > "$WORK/.git/hooks/pre-push"
before="$(remote_head)"
commit_change "previous hook blocks"
push_main
if [[ "$LAST_STATUS" != "0" ]]; then pass "previous hook can still block the push"; else fail "previous hook failure did not block"; fi
assert_eq "remote unchanged when previous hook blocks" "$(remote_head)" "$before"

echo "== previous repo-local core.hooksPath"
setup_repo
mkdir -p "$WORK/custom-hooks"
printf '#!/bin/sh\ncat > /dev/null\necho ran > "$(git rev-parse --show-toplevel)/CHAINED_CUSTOM"\n' > "$WORK/custom-hooks/pre-push"
chmod +x "$WORK/custom-hooks/pre-push"
git_work config --local core.hooksPath custom-hooks
install_hooks
assert_eq "hooksPath switched to .githooks" "$(git_work config --local --get core.hooksPath)" ".githooks"
commit_change "chain custom"
push_main
assert_eq "push succeeds with previous hooksPath" "$LAST_STATUS" "0"
assert_eq "previous hooksPath hook ran" "$(cat "$WORK/CHAINED_CUSTOM" 2>/dev/null || echo missing)" "ran"
install_hooks --uninstall
assert_eq "uninstall restores previous hooksPath" "$(git_work config --local --get core.hooksPath)" "custom-hooks"
assert_eq "recorded state is cleared" "$(git_work config --local --get cbi.prevHooksPath || echo unset)" "unset"

echo "== previous global core.hooksPath"
setup_repo
mkdir -p "$TMP/global-hooks"
printf '#!/bin/sh\ncat > /dev/null\necho ran > "$(git rev-parse --show-toplevel)/CHAINED_GLOBAL"\n' > "$TMP/global-hooks/pre-push"
chmod +x "$TMP/global-hooks/pre-push"
git config --file "$GIT_CONFIG_GLOBAL" core.hooksPath "$TMP/global-hooks"
global_before="$(cat "$GIT_CONFIG_GLOBAL")"
install_hooks
commit_change "chain global"
push_main
assert_eq "push succeeds with global hooksPath" "$LAST_STATUS" "0"
assert_eq "global hook ran" "$(cat "$WORK/CHAINED_GLOBAL" 2>/dev/null || echo missing)" "ran"
install_hooks --uninstall
assert_eq "uninstall unsets only the local value" "$(git_work config --local --get core.hooksPath || echo unset)" "unset"
assert_eq "global config is byte-identical" "$(cat "$GIT_CONFIG_GLOBAL")" "$global_before"

if [[ "$failures" -gt 0 ]]; then
  printf '%s assertion(s) failed\n' "$failures" >&2
  exit 1
fi
echo "all install-git-hooks tests passed"
