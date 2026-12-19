#!/usr/bin/env bash
#
# health-gate.sh — enforce the health-score floor on a clean-ancestry snapshot.
#
# Churn is computed from `git log --all`, so the score moves when unrelated
# branches exist in the checkout. This script scores a throwaway repository
# that contains one commit and its ancestry and nothing else, and maps an
# existing Istanbul coverage/coverage-final.json (absolute paths) onto it.
#
# Usage: health-gate.sh [--min-score N] [--ref REV] [--cli "CMD"] [--out FILE]
#   --min-score N  floor, default 90; a lower score exits 1
#   --ref REV      commit to measure, default HEAD (the committed tree only)
#   --cli "CMD"    scorer command, default: node <repo>/dist/cli.js
#   --out FILE     health JSON destination, default coverage/health-gate.json
#   $HEALTH_LABEL        heading for the report, default "Health gate"
#   $HEALTH_REPORT_ONLY  set to 1 to print the result and exit 0 when scored
#   $COVERAGE_ROOT       directory the coverage was produced in, default repo root
#   $GITHUB_STEP_SUMMARY when set, a markdown report is appended to it
#
# Needs coverage/coverage-final.json and coverage/coverage-meta.json (pnpm
# test:coverage writes both). The meta file names the commit the coverage was
# produced for; it must be the commit scored here, or the coverage is stale.
# Exit codes: 0 pass, 1 below floor, 2 misuse, missing, stale or unmapped
# coverage, or scorer failure.

set -euo pipefail

MIN_SCORE=90
REF=HEAD
CLI_CMD=""
OUT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --min-score) MIN_SCORE="${2:-}"; shift 2 ;;
    --ref) REF="${2:-}"; shift 2 ;;
    --cli) CLI_CMD="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    *) echo "error: unknown argument: $1" >&2; exit 2 ;;
  esac
done

if ! [[ "$MIN_SCORE" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
  echo "error: --min-score must be a number, got '$MIN_SCORE'" >&2
  exit 2
fi

ROOT="$(git rev-parse --show-toplevel)" || exit 2
SHA="$(git -C "$ROOT" rev-parse --verify "${REF}^{commit}")" || exit 2
COVERAGE_FILE="$ROOT/coverage/coverage-final.json"
COVERAGE_ROOT="${COVERAGE_ROOT:-$ROOT}"
OUT="${OUT:-$ROOT/coverage/health-gate.json}"
LABEL="${HEALTH_LABEL:-Health gate}"

if [[ ! -s "$COVERAGE_FILE" ]]; then
  echo "error: $COVERAGE_FILE is missing or empty; run 'pnpm test:coverage' first" >&2
  exit 2
fi

META_FILE="$ROOT/coverage/coverage-meta.json"
if [[ ! -s "$META_FILE" ]]; then
  echo "error: $META_FILE is missing or empty; run 'pnpm test:coverage' first" >&2
  exit 2
fi
META_SHA="$(node -e '
  const meta = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(typeof meta.sha === "string" ? meta.sha : "");
' "$META_FILE" 2>/dev/null)" || META_SHA=""
if [[ -z "$META_SHA" ]]; then
  echo "error: $META_FILE has no readable sha; rerun 'pnpm test:coverage'" >&2
  exit 2
fi
if [[ "$META_SHA" != "$SHA" ]]; then
  echo "error: coverage was generated for ${META_SHA:0:12} but the gate scores ${SHA:0:12}; rerun coverage on this commit" >&2
  exit 2
fi

if [[ -n "$CLI_CMD" ]]; then
  read -r -a CLI <<< "$CLI_CMD"
else
  if [[ ! -f "$ROOT/dist/cli.js" ]]; then
    echo "error: $ROOT/dist/cli.js is missing; run 'pnpm build' first" >&2
    exit 2
  fi
  CLI=(node "$ROOT/dist/cli.js")
fi

SNAP="$(mktemp -d)"
trap 'rm -rf "$SNAP"' EXIT

git -C "$SNAP" init -q
git -C "$SNAP" -c protocol.version=2 fetch -q "$ROOT" "$SHA"
git -C "$SNAP" -c advice.detachedHead=false checkout -q --detach "$SHA"

EXTRA_REFS="$(git -C "$SNAP" for-each-ref | wc -l | tr -d ' ')"
if [[ "$EXTRA_REFS" != "0" ]]; then
  echo "error: snapshot has $EXTRA_REFS refs; churn would not be isolated" >&2
  exit 2
fi
COMMITS="$(git -C "$SNAP" rev-list --count HEAD)"

cp -R "$ROOT/coverage" "$SNAP/coverage"
node -e '
  const fs = require("fs");
  const [file, from, to] = process.argv.slice(1);
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const prefix = from.replace(/\/+$/, "") + "/";
  const remap = (p) => (p.startsWith(prefix) ? to + "/" + p.slice(prefix.length) : p);
  const out = {};
  let mapped = 0;
  for (const [key, entry] of Object.entries(data)) {
    if (key.startsWith(prefix) || !key.startsWith("/")) mapped += 1;
    if (entry && typeof entry.path === "string") entry.path = remap(entry.path);
    out[remap(key)] = entry;
  }
  if (mapped === 0) {
    const sample = Object.keys(data)[0] ?? "(no entries)";
    console.error("error: no coverage path is under " + from + " (first key: " + sample + ")");
    console.error("       set COVERAGE_ROOT to the directory the coverage ran in");
    process.exit(2);
  }
  fs.writeFileSync(file, JSON.stringify(out));
' "$SNAP/coverage/coverage-final.json" "$COVERAGE_ROOT" "$SNAP" || exit 2

mkdir -p "$(dirname "$OUT")"
set +e
(cd "$SNAP" && "${CLI[@]}" health . --json --force --min-score "$MIN_SCORE") > "$OUT"
SCORER_STATUS=$?
set -e

if [[ "$SCORER_STATUS" -gt 1 ]]; then
  echo "error: scorer exited with status $SCORER_STATUS" >&2
  exit 2
fi

HEALTH_LABEL_ENV="$LABEL" HEALTH_SHA="$SHA" HEALTH_COMMITS="$COMMITS" \
  HEALTH_EXTRA_REFS="$EXTRA_REFS" HEALTH_CLI_DESC="${CLI[*]}" node -e '
  const fs = require("fs");
  const e = process.env;
  const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const status = r.verdict === "pass" ? "PASS" : "FAIL";
  const missing = r.files.filter((f) => f.coverageSource !== "istanbul").map((f) => f.file);
  const lines = [
    `${e.HEALTH_LABEL_ENV}: score ${r.score} / floor ${r.minScore} -> ${status}`,
    `scorer: ${e.HEALTH_CLI_DESC}`,
    `commit: ${e.HEALTH_SHA.slice(0, 12)} (${e.HEALTH_COMMITS} commits in ancestry, ${e.HEALTH_EXTRA_REFS} extra refs)`,
    `coverage: source=${r.coverage.source}, ${r.coverage.coveredFiles}/${r.coverage.totalFiles} files covered`,
    "components:",
    ...Object.entries(r.components).map(([k, v]) => `  ${k.padEnd(20)} ${v}`),
    `missing coverage (${missing.length}):`,
    ...missing.map((f) => `  ${f}`),
  ];
  console.log(lines.join("\n"));
  if (e.GITHUB_STEP_SUMMARY) {
    const md = [
      `### ${e.HEALTH_LABEL_ENV}: ${r.score} / ${r.minScore} (${status})`,
      "",
      `Scorer \`${e.HEALTH_CLI_DESC}\` on \`${e.HEALTH_SHA.slice(0, 12)}\`, coverage source \`${r.coverage.source}\` (${r.coverage.coveredFiles}/${r.coverage.totalFiles} files).`,
      "",
      "| Component | Score |",
      "| --- | --- |",
      ...Object.entries(r.components).map(([k, v]) => `| ${k} | ${v} |`),
      "",
      `<details><summary>Files without coverage (${missing.length})</summary>`,
      "",
      ...missing.map((f) => `- \`${f}\``),
      "",
      "</details>",
      "",
    ].join("\n");
    fs.appendFileSync(e.GITHUB_STEP_SUMMARY, md);
  }
  if (r.coverage.source !== "istanbul" || r.coverage.coveredFiles === 0) {
    console.error("error: coverage was not applied (source=" + r.coverage.source + ", covered=" + r.coverage.coveredFiles + ")");
    process.exit(2);
  }
' "$OUT" || exit 2

if [[ "$SCORER_STATUS" -eq 1 && "${HEALTH_REPORT_ONLY:-0}" != "1" ]]; then
  exit 1
fi
exit 0
