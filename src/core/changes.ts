import { execSync } from "node:child_process";
import path from "node:path";
import type { CodebaseGraph } from "../types/index.js";

export interface ChangesResult {
  scope: string;
  changedFiles: string[];
  changedSymbols: Array<{ file: string; symbols: string[] }>;
  affectedFiles: string[];
  fileRiskMetrics: Array<{ file: string; blastRadius: number; complexity: number; churn: number }>;
}

export type ChangesError = { error: string; scope: string };

export const CHANGE_SCOPES = ["staged", "unstaged", "all"] as const;

type ChangeImpact = Omit<ChangesResult, "scope">;

function diffCommandFor(scope: string): string {
  if (scope === "staged") return "git diff --relative --cached --name-only";
  if (scope === "unstaged") return "git diff --relative --name-only";
  return "git diff --relative HEAD --name-only";
}

function listChangedFiles(scope: string, rootDir: string): string[] {
  const output = execSync(diffCommandFor(scope), {
    cwd: path.resolve(rootDir),
    encoding: "utf-8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  return output ? output.split("\n").filter((file) => file.length > 0) : [];
}

function groupBy(entries: Iterable<[string, string]>): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const [key, value] of entries) {
    const existing = grouped.get(key);
    if (existing) existing.push(value);
    else grouped.set(key, [value]);
  }
  return grouped;
}

function lookupBySuffix<T>(index: ReadonlyMap<string, T[]>, keys: readonly string[], file: string): T[] {
  return index.get(file) ?? keys.filter((key) => file.endsWith(key)).flatMap((key) => index.get(key) ?? []);
}

function analyzeChangedFiles(graph: CodebaseGraph, changedFiles: string[]): ChangeImpact {
  const symbolsByFile = groupBy([...graph.symbolMetrics.values()].map((m) => [m.file, m.name]));
  const dependentsByTarget = groupBy(graph.edges.map((e) => [e.target, e.source]));
  const fileMetricKeys = [...graph.fileMetrics.keys()];

  const changedSymbols: ChangeImpact["changedSymbols"] = [];
  const affectedFiles: string[] = [];
  const fileRiskMetrics: ChangeImpact["fileRiskMetrics"] = [];

  for (const file of changedFiles) {
    const symbols = lookupBySuffix(symbolsByFile, fileMetricKeys, file);
    if (symbols.length > 0) changedSymbols.push({ file, symbols });

    affectedFiles.push(...lookupBySuffix(dependentsByTarget, fileMetricKeys, file));

    const matchKey = graph.fileMetrics.has(file) ? file : fileMetricKeys.find((key) => file.endsWith(key));
    const metrics = matchKey ? graph.fileMetrics.get(matchKey) : undefined;
    if (metrics) {
      fileRiskMetrics.push({
        file,
        blastRadius: metrics.blastRadius,
        complexity: metrics.cyclomaticComplexity,
        churn: metrics.churn,
      });
    }
  }

  return { changedFiles, changedSymbols, affectedFiles: [...new Set(affectedFiles)], fileRiskMetrics };
}

/**
 * Detect changed files from `git diff` and attach graph risk facts.
 *
 * @param graph - Analyzed codebase graph.
 * @param scope - `staged`, `unstaged`, or `all` (default; unknown values diff against HEAD).
 * @param rootDir - Directory to run git in (default: current directory).
 * @returns Changed files, symbols, affected dependents and per-file risk, or an error when git is unavailable.
 */
export function computeChanges(
  graph: CodebaseGraph,
  scope?: string,
  rootDir = process.cwd(),
): ChangesResult | ChangesError {
  const diffScope = scope ?? "all";
  try {
    return { scope: diffScope, ...analyzeChangedFiles(graph, listChangedFiles(diffScope, rootDir)) };
  } catch {
    return { error: "Git not available or not in a git repository", scope: diffScope };
  }
}
