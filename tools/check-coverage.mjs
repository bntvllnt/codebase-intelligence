#!/usr/bin/env node
// check-coverage.mjs — fail on missing, stale, incomplete or below-floor coverage evidence.
//
//   node tools/check-coverage.mjs [--floor N] [--root DIR] [--coverage-dir DIR]
//   node tools/check-coverage.mjs --write-meta --shards N [--root DIR] [--coverage-dir DIR]
//
// Reads coverage/coverage-final.json (Istanbul format), coverage-summary.json and
// coverage-meta.json and compares them with the files git says are executable
// source, using the same scope as vitest (tools/coverage-scope.json).
// Exit codes: 0 evidence is valid and at or above the floor, 1 it is not, 2 misuse.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(TOOLS_DIR, "..");
const SCOPE_FILE = path.join(TOOLS_DIR, "coverage-scope.json");
export const METRICS = ["statements", "branches", "functions", "lines"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function loadScope(file = SCOPE_FILE) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** Tracked and untracked-but-not-ignored files matching `patterns`, minus `excludes`, that exist on disk. */
export function listFiles(root, patterns, excludes = []) {
  const specs = [...patterns.map((p) => `:(glob)${p}`), ...excludes.map((p) => `:(exclude,glob)${p}`)];
  const out = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...specs]);
  const files = out.split("\0").filter(Boolean);
  return [...new Set(files)].filter((file) => fs.existsSync(path.join(root, file))).sort();
}

/** Every file that must appear in the coverage data. */
export function expectedFiles(root, scope) {
  return listFiles(root, scope.include, scope.exclude.map((entry) => entry.pattern));
}

function readJson(file, name) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { problem: `${name} is missing or unreadable (${file})` };
  }
  if (text.trim() === "") return { problem: `${name} is empty` };
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { problem: `${name} is not valid JSON: ${error.message}` };
  }
  return isObject(value) ? { value } : { problem: `${name} is not a JSON object` };
}

const count = (hits) => ({ covered: hits.filter((hit) => hit > 0).length, total: hits.length });

/** Statement, branch, function and line counts of one Istanbul file entry (lines follow istanbul-lib-coverage). */
export function fileMetrics(entry) {
  const lineHits = new Map();
  for (const [id, hits] of Object.entries(entry.s)) {
    const line = entry.statementMap[id]?.start?.line;
    if (line !== undefined) lineHits.set(line, Math.max(lineHits.get(line) ?? 0, hits));
  }
  return {
    statements: count(Object.values(entry.s)),
    branches: count(Object.values(entry.b).flat()),
    functions: count(Object.values(entry.f)),
    lines: count([...lineHits.values()]),
    uncoveredLines: [...lineHits].filter(([, hits]) => hits === 0).map(([line]) => line).sort((a, b) => a - b),
  };
}

export const percent = ({ covered, total }) => (total === 0 ? 100 : (covered / total) * 100);
// Truncated, never rounded up, so a figure shown as 98.00 cannot have failed a 98 floor.
const show = (value) => (Math.floor(value * 100) / 100).toFixed(2);

function sumTotals(rows) {
  const totals = Object.fromEntries(METRICS.map((metric) => [metric, { covered: 0, total: 0 }]));
  for (const row of rows) {
    for (const metric of METRICS) {
      totals[metric].covered += row.metrics[metric].covered;
      totals[metric].total += row.metrics[metric].total;
    }
  }
  return totals;
}

const entryIsWellFormed = (entry) =>
  isObject(entry) && ["s", "b", "f", "statementMap"].every((key) => isObject(entry[key]));

function toRelative(root, key) {
  const absolute = path.isAbsolute(key) ? key : path.join(root, key);
  return path.relative(root, absolute).split(path.sep).join("/");
}

function classifyCovered(root, final, expected) {
  const allowed = new Set(expected);
  const rows = [];
  const stale = [];
  const malformed = [];
  for (const [key, entry] of Object.entries(final)) {
    const file = toRelative(root, key);
    if (file === ".." || file.startsWith("../") || path.isAbsolute(file)) stale.push(`${key} (outside the repository)`);
    else if (!fs.existsSync(path.join(root, file))) stale.push(`${file} (no longer exists)`);
    else if (!allowed.has(file)) stale.push(`${file} (not executable source in scope)`);
    else if (!entryIsWellFormed(entry)) malformed.push(file);
    else rows.push({ file, metrics: fileMetrics(entry) });
  }
  return { rows, stale, malformed };
}

function checkMeta(coverageDir, head) {
  const { value, problem } = readJson(path.join(coverageDir, "coverage-meta.json"), "coverage-meta.json");
  if (problem) return { problems: [problem] };
  const problems = [];
  if (typeof value.sha !== "string" || value.sha === "") problems.push("coverage-meta.json has no sha");
  else if (value.sha !== head) {
    problems.push(`coverage is stale: it was generated for ${value.sha.slice(0, 12)} but HEAD is ${head.slice(0, 12)}`);
  }
  if (!Number.isInteger(value.vitestShards) || value.vitestShards < 1) {
    problems.push("coverage-meta.json has no positive integer vitestShards");
  }
  if (Number.isNaN(Date.parse(value.generatedAt))) problems.push("coverage-meta.json has no valid generatedAt");
  return { problems, meta: value };
}

function checkSummary(coverageDir, totals) {
  const { value, problem } = readJson(path.join(coverageDir, "coverage-summary.json"), "coverage-summary.json");
  if (problem) return [problem];
  return METRICS.flatMap((metric) => {
    const reported = value.total?.[metric];
    const mine = totals[metric];
    const same = reported?.covered === mine.covered && reported?.total === mine.total;
    return same
      ? []
      : [`coverage-summary.json disagrees with coverage-final.json on ${metric} (${reported?.covered}/${reported?.total} vs ${mine.covered}/${mine.total})`];
  });
}

/**
 * Validate the coverage evidence in `coverageDir` against the repository at `root`.
 * Returns every problem found (empty means the evidence is valid and meets the floor).
 */
export function checkCoverage({ root, coverageDir = path.join(root, "coverage"), floor, scope = loadScope() }) {
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const expected = expectedFiles(root, scope);
  const metaCheck = checkMeta(coverageDir, head);
  const problems = [...metaCheck.problems];
  if (expected.length === 0) problems.push("no executable source files found by git; is --root a repository checkout?");

  const finalRead = readJson(path.join(coverageDir, "coverage-final.json"), "coverage-final.json");
  if (finalRead.problem) return { problems: [...problems, finalRead.problem], expected, rows: [], totals: undefined, meta: metaCheck.meta, floor };
  if (Object.keys(finalRead.value).length === 0) problems.push("coverage-final.json has no files");

  const { rows, stale, malformed } = classifyCovered(root, finalRead.value, expected);
  const seen = new Set(rows.map((row) => row.file));
  const missing = expected.filter((file) => !seen.has(file) && !malformed.includes(file));
  if (missing.length > 0) problems.push(`${missing.length} expected file(s) are absent from the coverage data (incomplete shard union or never loaded): ${missing.join(", ")}`);
  if (stale.length > 0) problems.push(`${stale.length} covered path(s) are stale: ${stale.join(", ")}`);
  if (malformed.length > 0) problems.push(`${malformed.length} coverage entr(ies) are malformed: ${malformed.join(", ")}`);

  const totals = sumTotals(rows);
  problems.push(...checkSummary(coverageDir, totals));
  for (const metric of METRICS) {
    if (percent(totals[metric]) < floor) {
      problems.push(`${metric} coverage ${show(percent(totals[metric]))}% (${totals[metric].covered}/${totals[metric].total}) is below the ${floor}% floor`);
    }
  }
  return { problems, expected, rows, totals, meta: metaCheck.meta, floor };
}

function lineRanges(lines) {
  const ranges = [];
  for (const line of lines) {
    const last = ranges[ranges.length - 1];
    if (last && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  const text = ranges.slice(0, 10).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  return ranges.length > 10 ? [...text, `+${ranges.length - 10} more`].join(", ") : text.join(", ");
}

const weakest = (row) => Math.min(...METRICS.map((metric) => percent(row.metrics[metric])));
const gaps = (row) => METRICS.reduce((sum, metric) => sum + row.metrics[metric].total - row.metrics[metric].covered, 0);

function belowFull(rows) {
  return rows
    .filter((row) => METRICS.some((metric) => percent(row.metrics[metric]) < 100))
    .sort((a, b) => weakest(a) - weakest(b) || gaps(b) - gaps(a) || a.file.localeCompare(b.file));
}

function describeUnmeasured(root, scope, rows) {
  const lines = ["", "Not counted in the figures above:"];
  const typeOnly = rows.filter((row) => row.metrics.statements.total === 0 && row.metrics.functions.total === 0);
  lines.push(`  type-only (${typeOnly.length}): in scope with zero executable statements, so they add 0/0 and any code added later is counted`);
  for (const row of typeOnly) lines.push(`    ${row.file}`);
  for (const entry of scope.exclude) {
    const files = listFiles(root, [entry.pattern]);
    lines.push(`  ${entry.category}: ${entry.pattern} (${files.length} files) - ${entry.reason}`);
  }
  for (const entry of scope.unmeasured) {
    const files = listFiles(root, entry.patterns);
    lines.push(`  ${entry.category}${entry.category === "generated" ? "" : ` (${files.length})`}: ${entry.patterns.join(", ")} - ${entry.reason}`);
    for (const file of files) lines.push(`    ${file}${entry.category === "shell" ? shellSuite(root, file, entry.suites) : ""}`);
  }
  return lines;
}

function shellSuite(root, file, suites = {}) {
  if (path.posix.basename(file).startsWith("test-")) return "  [behavior suite]";
  const suite = suites[file] ?? path.posix.join(path.posix.dirname(file), `test-${path.posix.basename(file)}`);
  return fs.existsSync(path.join(root, suite)) ? `  -> ${suite}` : "  -> no behavior suite";
}

export function formatReport({ root, scope, result }) {
  const { problems, rows, totals, meta, floor } = result;
  const lines = [`Coverage evidence for ${root}`];
  if (meta?.sha) lines.push(`commit ${String(meta.sha).slice(0, 12)}, ${meta.vitestShards} shard(s), generated ${meta.generatedAt}${meta.dirty ? " (working tree had uncommitted changes)" : ""}`);
  if (totals) {
    lines.push("", `Totals (floor ${floor}% each):`);
    for (const metric of METRICS) {
      const t = totals[metric];
      lines.push(`  ${metric.padEnd(11)} ${String(t.covered).padStart(6)} / ${String(t.total).padEnd(6)} ${show(percent(t)).padStart(6)}%`);
    }
    const weak = belowFull(rows);
    lines.push("", `Files below 100% (${weak.length} of ${rows.length}), worst first:`);
    for (const row of weak) {
      const cells = METRICS.map((metric) => show(percent(row.metrics[metric])).padStart(6)).join(" ");
      lines.push(`  ${cells}  ${row.file}${row.metrics.uncoveredLines.length > 0 ? `  lines ${lineRanges(row.metrics.uncoveredLines)}` : ""}`);
    }
    lines.push(`  (columns: ${METRICS.join(", ")})`);
    lines.push(...describeUnmeasured(root, scope, rows));
  }
  lines.push("", problems.length === 0 ? "RESULT: coverage evidence is valid and meets the floor" : `RESULT: FAIL (${problems.length})`);
  for (const problem of problems) lines.push(`  - ${problem}`);
  return `${lines.join("\n")}\n`;
}

/** Record which commit and how many vitest shards produced the coverage in `coverageDir`. */
export function writeMeta({ root, coverageDir = path.join(root, "coverage"), shards, now = new Date() }) {
  const meta = {
    sha: git(root, ["rev-parse", "HEAD"]).trim(),
    generatedAt: now.toISOString(),
    vitestShards: shards,
    dirty: git(root, ["status", "--porcelain", "--untracked-files=no"]).trim() !== "",
  };
  fs.mkdirSync(coverageDir, { recursive: true });
  fs.writeFileSync(path.join(coverageDir, "coverage-meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

const USAGE = `usage: check-coverage.mjs [--floor N] [--root DIR] [--coverage-dir DIR]
       check-coverage.mjs --write-meta --shards N [--root DIR] [--coverage-dir DIR]
`;

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      floor: { type: "string" },
      root: { type: "string" },
      "coverage-dir": { type: "string" },
      shards: { type: "string" },
      "write-meta": { type: "boolean" },
    },
  });
  const root = path.resolve(values.root ?? DEFAULT_ROOT);
  const coverageDir = path.resolve(values["coverage-dir"] ?? path.join(root, "coverage"));
  return { values, root, coverageDir };
}

const positiveNumber = (text) => /^\d+(\.\d+)?$/.test(text) && Number(text) > 0;

/** Run the CLI. Returns the exit code instead of exiting so it can be tested in process. */
export function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  let options;
  try {
    options = parseOptions(argv);
  } catch (error) {
    io.stderr.write(`error: ${error.message}\n${USAGE}`);
    return 2;
  }
  const { values, root, coverageDir } = options;
  if (values["write-meta"]) {
    if (!/^[1-9]\d*$/.test(values.shards ?? "")) {
      io.stderr.write(`error: --write-meta needs --shards N (a positive integer)\n${USAGE}`);
      return 2;
    }
    const meta = writeMeta({ root, coverageDir, shards: Number(values.shards) });
    io.stdout.write(`wrote ${path.join(coverageDir, "coverage-meta.json")} for ${meta.sha.slice(0, 12)}\n`);
    return 0;
  }
  const scope = loadScope();
  const floorText = values.floor ?? String(scope.floor);
  if (!positiveNumber(floorText)) {
    io.stderr.write(`error: --floor must be a positive number, got '${floorText}'\n${USAGE}`);
    return 2;
  }
  const result = checkCoverage({ root, coverageDir, floor: Number(floorText), scope });
  io.stdout.write(formatReport({ root, scope, result }));
  return result.problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
