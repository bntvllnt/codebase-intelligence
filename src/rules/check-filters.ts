import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import type { CheckSuppression, Finding } from "../types/index.js";

interface ChangedRange {
  start: number;
  end: number;
}

export type ChangedRanges = Map<string, ChangedRange[]>;

/** Normalize a finding path to forward slashes for comparison with git output. */
function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function runGitDiff(rootDir: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf-8",
      timeout: 10000,
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/**
 * Files changed since baseRef, relative to rootDir (git --relative, so a check target
 * that is a subdirectory of the repo still matches finding paths). Forward-slash
 * normalized. null when git/base is unavailable.
 */
export function changedFilesSince(rootDir: string, baseRef: string): Set<string> | null {
  const out = runGitDiff(rootDir, ["diff", "--name-only", "--relative", `${baseRef}...HEAD`]);
  if (out === null) return null;
  return new Set(out.split("\n").map((l) => l.trim()).filter(Boolean));
}

function addRange(ranges: ChangedRanges, file: string, start: number, count: number): void {
  if (count <= 0) return;
  const normalized = toPosix(file);
  const list = ranges.get(normalized) ?? [];
  list.push({ start, end: start + count - 1 });
  ranges.set(normalized, list);
}

function fileFromDiffHeader(line: string): string | null {
  if (line.startsWith("+++ b/")) return line.slice("+++ b/".length).trim();
  const candidate = line.slice("+++ ".length).trim();
  return candidate === "/dev/null" ? null : candidate.replace(/^b\//, "");
}

/** Added-line ranges per file from a zero-context unified diff. */
export function parseUnifiedDiff(diff: string): ChangedRanges {
  const ranges: ChangedRanges = new Map();
  let currentFile: string | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      currentFile = fileFromDiffHeader(line);
      continue;
    }
    if (!currentFile || !line.startsWith("@@")) continue;
    const match = /\+(\d+)(?:,(\d+))?/.exec(line);
    if (!match) continue;
    const parsedCount = Number.parseInt(match[2], 10);
    const count = Number.isNaN(parsedCount) ? 1 : parsedCount;
    addRange(ranges, currentFile, Number.parseInt(match[1], 10), count);
  }
  return ranges;
}

export function changedRangesSince(rootDir: string, baseRef: string): ChangedRanges | null {
  const out = runGitDiff(rootDir, ["diff", "--unified=0", "--relative", `${baseRef}...HEAD`]);
  return out === null ? null : parseUnifiedDiff(out);
}

export function changedRangesFromDiffFile(rootDir: string, diffFile: string): ChangedRanges | null {
  try {
    return parseUnifiedDiff(fs.readFileSync(path.resolve(rootDir, diffFile), "utf-8"));
  } catch {
    return null;
  }
}

export function isTestOrDevPath(file: string): boolean {
  const normalized = toPosix(file);
  return normalized.includes("__tests__/")
    || normalized.includes("/tests/")
    || normalized.startsWith("tests/")
    || /\.(?:test|spec|stories)\.[cm]?[tj]sx?$/.test(normalized)
    || normalized.endsWith(".d.ts");
}

export function keepChangedFiles<T extends { file: string }>(items: T[], changed: ReadonlySet<string>): T[] {
  return items.filter((item) => changed.has(toPosix(item.file)));
}

function findingInRanges(finding: Finding, ranges: ChangedRanges): boolean {
  const list = ranges.get(toPosix(finding.file));
  if (!list) return false;
  const start = finding.line;
  const end = finding.endLine ?? finding.line;
  return list.some((range) => start <= range.end && end >= range.start);
}

function suppressionInRanges(suppression: CheckSuppression, ranges: ChangedRanges): boolean {
  const list = ranges.get(toPosix(suppression.file));
  if (!list) return false;
  const line = suppression.targetLine ?? suppression.line;
  return list.some((range) => line >= range.start && line <= range.end);
}

export function filterFindingsByRanges(findings: Finding[], ranges: ChangedRanges): Finding[] {
  return findings.filter((finding) => findingInRanges(finding, ranges));
}

export function filterSuppressionsByRanges(suppressions: CheckSuppression[], ranges: ChangedRanges): CheckSuppression[] {
  return suppressions.filter((suppression) => suppressionInRanges(suppression, ranges));
}
