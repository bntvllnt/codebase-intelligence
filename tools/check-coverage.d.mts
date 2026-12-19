/** Types for tools/check-coverage.mjs, so TypeScript tests can import it without casts. */

export type Metric = "statements" | "branches" | "functions" | "lines";

export interface Ratio {
  covered: number;
  total: number;
}

export interface FileMetrics extends Record<Metric, Ratio> {
  uncoveredLines: number[];
}

export interface FileRow {
  file: string;
  metrics: FileMetrics;
}

export interface ScopeExclude {
  category: string;
  pattern: string;
  reason: string;
}

export interface ScopeUnmeasured {
  category: string;
  patterns: string[];
  reason: string;
}

export interface CoverageScope {
  floor: number;
  include: string[];
  exclude: ScopeExclude[];
  unmeasured: ScopeUnmeasured[];
}

export interface CoverageMeta {
  sha: string;
  generatedAt: string;
  vitestShards: number;
  dirty?: boolean;
}

export interface CheckResult {
  problems: string[];
  expected: string[];
  rows: FileRow[];
  totals: Record<Metric, Ratio> | undefined;
  meta: CoverageMeta | undefined;
  floor: number;
}

export interface CheckOptions {
  root: string;
  coverageDir?: string;
  floor: number;
  scope?: CoverageScope;
}

export interface OutputStream {
  write(text: string): unknown;
}

export const METRICS: readonly Metric[];
export function loadScope(file?: string): CoverageScope;
export function listFiles(root: string, patterns: string[], excludes?: string[]): string[];
export function expectedFiles(root: string, scope: CoverageScope): string[];
export function fileMetrics(entry: unknown): FileMetrics;
export function percent(ratio: Ratio): number;
export function checkCoverage(options: CheckOptions): CheckResult;
export function formatReport(input: { root: string; scope: CoverageScope; result: CheckResult }): string;
export function writeMeta(options: { root: string; coverageDir?: string; shards: number; now?: Date }): CoverageMeta;
export function main(argv: string[], io?: { stdout: OutputStream; stderr: OutputStream }): number;
