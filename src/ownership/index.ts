import path from "path";
import type { CodebaseGraph, FileMetrics } from "../types/index.js";
import {
  blameAuthors,
  codeownerFor,
  normalizePath,
  packageNameFor,
  parseCodeowners,
  type CodeownersEntry,
} from "./sources.js";

export type OwnershipGroupBy = "owner" | "package" | "directory";

export interface OwnershipOptions {
  groupBy?: OwnershipGroupBy;
  effort?: number;
}

export interface OwnershipFile {
  file: string;
  owner: string;
  package: string;
  directory: string;
  churn: number;
  riskScore: number;
  busFactor: number;
  hasTests: boolean;
  coverageGap: boolean;
  evidence: string[];
}

export interface OwnershipGroup {
  key: string;
  files: number;
  owners: string[];
  busFactor: number;
  riskScore: number;
  churn: number;
  coverageGaps: number;
  evidence: string[];
}

export interface OwnershipResult {
  groupBy: OwnershipGroupBy;
  summary: string;
  files: OwnershipFile[];
  groups: OwnershipGroup[];
  hotspots: OwnershipGroup[];
}

function groupKey(file: OwnershipFile, groupBy: OwnershipGroupBy): string {
  if (groupBy === "owner") return file.owner;
  if (groupBy === "package") return file.package;
  return file.directory;
}

function ownershipFile(rootDir: string, file: string, metrics: FileMetrics, codeowners: readonly CodeownersEntry[]): OwnershipFile {
  const authors = blameAuthors(rootDir, file);
  const owner = codeownerFor(file, codeowners);
  const pkg = packageNameFor(rootDir, file);
  const busFactor = Math.max(authors.size, owner === "unowned" ? 0 : owner.split(",").length);
  const coverageGap = !metrics.hasTests && (metrics.fanIn > 0 || metrics.blastRadius > 0 || metrics.cyclomaticComplexity >= 5);
  const riskScore = metrics.cyclomaticComplexity + metrics.churn + metrics.blastRadius + metrics.fanIn + (coverageGap ? 5 : 0);
  return {
    file,
    owner,
    package: pkg,
    directory: normalizePath(path.dirname(file)),
    churn: metrics.churn,
    riskScore,
    busFactor,
    hasTests: metrics.hasTests,
    coverageGap,
    evidence: [
      `owner=${owner}`,
      `authors=${String(authors.size)}`,
      `package=${pkg}`,
      `risk=${riskScore.toFixed(2)}`,
      `coverageGap=${String(coverageGap)}`,
    ],
  };
}

function summarizeGroup(key: string, groupFiles: readonly OwnershipFile[]): OwnershipGroup {
  const owners = [...new Set(groupFiles.map((file) => file.owner))].sort();
  const riskScore = groupFiles.reduce((sum, file) => sum + file.riskScore, 0);
  const busFactor = Math.max(...groupFiles.map((file) => file.busFactor), 0);
  const coverageGaps = groupFiles.filter((file) => file.coverageGap).length;
  return {
    key,
    files: groupFiles.length,
    owners,
    busFactor,
    riskScore: Math.round(riskScore * 100) / 100,
    churn: groupFiles.reduce((sum, file) => sum + file.churn, 0),
    coverageGaps,
    evidence: [`files=${String(groupFiles.length)}`, `owners=${owners.join(",")}`, `busFactor=${String(busFactor)}`, `coverageGaps=${String(coverageGaps)}`],
  };
}

function buildGroups(files: readonly OwnershipFile[], groupBy: OwnershipGroupBy, minRisk: number): OwnershipGroup[] {
  const grouped = new Map<string, OwnershipFile[]>();
  for (const file of files.filter((item) => item.riskScore >= minRisk)) {
    const key = groupKey(file, groupBy);
    const list = grouped.get(key) ?? [];
    list.push(file);
    grouped.set(key, list);
  }

  return [...grouped.entries()]
    .map(([key, groupFiles]) => summarizeGroup(key, groupFiles))
    .sort((left, right) => right.riskScore - left.riskScore || left.key.localeCompare(right.key));
}

/**
 * Join each non-test file's CODEOWNERS entry, git authors and risk metrics, then group them by owner, package or directory.
 */
export function computeOwnership(graph: CodebaseGraph, rootDir: string, options: OwnershipOptions = {}): OwnershipResult {
  const groupBy = options.groupBy ?? "owner";
  const codeowners = parseCodeowners(rootDir);
  const files: OwnershipFile[] = [];

  for (const node of graph.nodes.filter((item) => item.type === "file")) {
    const metrics = graph.fileMetrics.get(node.id);
    if (!metrics || metrics.isTestFile) continue;
    files.push(ownershipFile(rootDir, node.id, metrics, codeowners));
  }

  const groups = buildGroups(files, groupBy, options.effort ?? 0);
  return {
    groupBy,
    summary: `${groups.length} ${groupBy} group(s); top risk ${groups[0]?.key ?? "none"}.`,
    files: files.sort((left, right) => right.riskScore - left.riskScore || left.file.localeCompare(right.file)),
    groups,
    hotspots: groups.slice(0, 10),
  };
}

export function formatOwnershipText(result: OwnershipResult): string {
  const lines = [`Ownership grouped by ${result.groupBy}`, result.summary, ""];
  for (const group of result.hotspots) {
    lines.push(`${group.key}: ${String(group.files)} file(s), risk ${group.riskScore.toFixed(2)}, bus factor ${String(group.busFactor)}, coverage gaps ${String(group.coverageGaps)}`);
  }
  return lines.join("\n");
}
