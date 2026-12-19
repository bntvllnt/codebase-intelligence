#!/usr/bin/env node
// shard-plan.mjs — split test files into CI shards by measured duration.
//
//   node tools/shard-plan.mjs --from REPORT.json [--root DIR] [--out FILE]
//
// Vitest's default sharding sorts files by a hash of their path and gives each
// shard the same number of files, so one shard can get most of the slow suites.
// vitest.config.ts uses shardSpecs() instead: longest file first, each onto the
// shard with the least total time so far. Weights come from tools/test-durations.json;
// a file missing from it weighs the median, and none weighs under MIN_WEIGHT. The CLI refreshes that file from a
// vitest JSON report (`vitest run --reporter=json --outputFile=REPORT.json`).
// Exit codes: 0 written, 2 misuse.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(TOOLS_DIR, "..");
export const DURATIONS_FILE = path.join(TOOLS_DIR, "test-durations.json");
/** Scheduling floor in seconds: every file costs at least its setup, even when it records 0.0. */
export const MIN_WEIGHT = 0.1;

/** Repository-relative path with forward slashes, the key used in test-durations.json. */
export function relativeKey(root, file) {
  return path.relative(root, file).split(path.sep).join("/");
}

function median(values) {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Partition `files` into `count` shards with balanced total weight.
 * Deterministic: ties break by path, then by lowest shard index.
 */
export function planShards(files, weights, count) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`shard count must be a positive integer, got ${String(count)}`);
  const fallback = median(Object.values(weights));
  const weightOf = (file) => Math.max(weights[file] ?? fallback, MIN_WEIGHT);
  const ordered = [...new Set(files)].sort((a, b) => weightOf(b) - weightOf(a) || (a < b ? -1 : 1));
  const shards = Array.from({ length: count }, () => ({ files: [], load: 0 }));
  for (const file of ordered) {
    const target = shards.reduce((best, shard) => (shard.load < best.load ? shard : best));
    target.files.push(file);
    target.load += weightOf(file);
  }
  return shards.map((shard) => shard.files.sort());
}

/** The specs (objects with an absolute `moduleId`) that belong to shard `index` of `count` (1-based). */
export function shardSpecs(specs, { root, weights, index, count }) {
  const keys = specs.map((spec) => relativeKey(root, spec.moduleId));
  const chosen = new Set(planShards(keys, weights, count)[index - 1]);
  return specs.filter((_, i) => chosen.has(keys[i]));
}

export function loadDurations(file = DURATIONS_FILE) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Per-file seconds (one decimal, sorted by path) from a vitest JSON report. */
export function durationsFromReport(report, root) {
  const out = {};
  for (const result of report.testResults ?? []) {
    out[relativeKey(root, result.name)] = Math.round((result.endTime - result.startTime) / 100) / 10;
  }
  return Object.fromEntries(Object.keys(out).sort().map((file) => [file, out[file]]));
}

export function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { from: { type: "string" }, root: { type: "string" }, out: { type: "string" } } }));
  } catch (err) {
    io.stderr.write(`${err.message}\n`);
    return 2;
  }
  if (!values.from) {
    io.stderr.write("usage: node tools/shard-plan.mjs --from REPORT.json [--root DIR] [--out FILE]\n");
    return 2;
  }
  const root = path.resolve(values.root ?? DEFAULT_ROOT);
  const out = values.out ?? DURATIONS_FILE;
  const durations = durationsFromReport(JSON.parse(fs.readFileSync(values.from, "utf8")), root);
  fs.writeFileSync(out, `${JSON.stringify(durations, null, 2)}\n`);
  io.stdout.write(`wrote ${String(Object.keys(durations).length)} test durations to ${out}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
