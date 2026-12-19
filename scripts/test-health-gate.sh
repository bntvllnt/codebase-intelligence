#!/usr/bin/env bash
#
# test-health-gate.sh — success and failure paths of health-gate.sh against the
# real built CLI (run `pnpm build` first) in a throwaway TypeScript repository.

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GATE="$ROOT/scripts/health-gate.sh"
CLI="$ROOT/dist/cli.js"
REPO="$(mktemp -d)"
trap 'rm -rf "$REPO"' EXIT

if [[ ! -f "$CLI" ]]; then
  echo "error: $CLI is missing; run 'pnpm build' first" >&2
  exit 2
fi

git -C "$REPO" init -q
git -C "$REPO" config user.email test@example.invalid
git -C "$REPO" config user.name test
git -C "$REPO" config commit.gpgsign false
mkdir -p "$REPO/src"
printf 'export function add(a: number, b: number): number {\n  return a + b;\n}\n' > "$REPO/src/math.ts"
printf 'import { add } from "./math.js";\nexport function twice(n: number): number {\n  return add(n, n);\n}\n' > "$REPO/src/util.ts"
printf '{"compilerOptions":{"strict":true,"module":"ESNext","target":"ES2022","moduleResolution":"bundler"},"include":["src"]}\n' > "$REPO/tsconfig.json"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m "fixture"

write_coverage() {
  local root="$1"
  mkdir -p "$REPO/coverage"
  node -e '
    const root = process.argv[1];
    const entry = (f) => ({ path: root + "/src/" + f, statementMap: { 0: {} }, s: { 0: 1 } });
    const data = { [root + "/src/math.ts"]: entry("math.ts"), [root + "/src/util.ts"]: entry("util.ts") };
    require("fs").writeFileSync(process.argv[2], JSON.stringify(data));
  ' "$root" "$REPO/coverage/coverage-final.json"
}

write_meta() {
  mkdir -p "$REPO/coverage"
  printf '%s\n' "$1" > "$REPO/coverage/coverage-meta.json"
}

meta_for() {
  printf '{"sha":"%s","generatedAt":"2026-01-01T00:00:00.000Z","vitestShards":1}' "$1"
}

failures=0
LAST_OUTPUT=""
LAST_STATUS=0

run() {
  local name="$1" expected="$2"
  shift 2
  LAST_OUTPUT="$(cd "$REPO" && "$@" 2>&1)"
  LAST_STATUS=$?
  if [[ "$LAST_STATUS" != "$expected" ]]; then
    printf 'FAIL %s: expected exit %s, got %s\n%s\n' "$name" "$expected" "$LAST_STATUS" "$LAST_OUTPUT" >&2
    failures=$((failures + 1))
    return
  fi
  printf 'OK    %s\n' "$name"
}

expect() {
  if ! grep -qF -- "$2" <<< "$LAST_OUTPUT"; then
    printf 'FAIL %s: output lacks "%s"\n%s\n' "$1" "$2" "$LAST_OUTPUT" >&2
    failures=$((failures + 1))
  fi
}

gate() {
  bash "$GATE" --cli "node $CLI" "$@"
}

rm -rf "$REPO/coverage"
run "missing coverage fails with exit 2" 2 gate --min-score 0
expect "missing coverage names the file" "coverage-final.json is missing"

HEAD_SHA="$(git -C "$REPO" rev-parse HEAD)"

write_coverage "$REPO"
run "coverage without metadata fails with exit 2" 2 gate --min-score 0
expect "missing metadata names the file" "coverage-meta.json is missing"

write_meta "$(meta_for "$(printf 'f%.0s' {1..40})")"
run "coverage generated for another commit is stale" 2 gate --min-score 0
expect "stale coverage names both commits" "coverage was generated for ffffffffffff but the gate scores ${HEAD_SHA:0:12}"

write_meta "{ not json"
run "unparseable metadata is rejected" 2 gate --min-score 0
expect "unparseable metadata says why" "has no readable sha"

write_meta '{"vitestShards":1}'
run "metadata without a sha is rejected" 2 gate --min-score 0
expect "sha-less metadata says why" "has no readable sha"

write_meta "$(meta_for "$HEAD_SHA")"
write_coverage "/nonexistent/other-root"
run "coverage from another root is rejected" 2 gate --min-score 0
expect "unmapped coverage explains the fix" "COVERAGE_ROOT"

write_coverage "$REPO"
run "score at or above the floor passes" 0 gate --min-score 0
expect "pass is reported" "-> PASS"
expect "coverage is applied" "source=istanbul, 2/2 files covered"
expect "history has no extra refs" "1 commits in ancestry, 0 extra refs"

run "score below the floor exits 1" 1 gate --min-score 100
expect "fail is reported" "-> FAIL"

HEALTH_REPORT_ONLY=1 run "report-only mode exits 0 below the floor" 0 gate --min-score 100
expect "report-only still prints FAIL" "-> FAIL"

run "non-numeric floor is rejected" 2 gate --min-score abc

git -C "$REPO" checkout -q -b side
printf '// side\n' >> "$REPO/src/math.ts"
git -C "$REPO" commit -q -am "side work"
git -C "$REPO" checkout -q -
run "other branches do not change the measured history" 0 gate --min-score 0
expect "ancestry ignores the side branch" "1 commits in ancestry, 0 extra refs"

DANGLING="$(git -C "$REPO" commit-tree "$(git -C "$REPO" rev-parse 'HEAD^{tree}')" -p HEAD -m "unreferenced")"
run "coverage recorded for HEAD cannot score another commit" 2 gate --min-score 0 --ref "$DANGLING"
expect "the mismatch names the scored commit" "but the gate scores ${DANGLING:0:12}"

write_meta "$(meta_for "$DANGLING")"
run "a commit that no ref points to can be measured" 0 gate --min-score 0 --ref "$DANGLING"
expect "dangling commit history is counted" "2 commits in ancestry, 0 extra refs"

if [[ "$failures" -gt 0 ]]; then
  printf '%s test(s) failed\n' "$failures" >&2
  exit 1
fi
echo "all health-gate tests passed"
