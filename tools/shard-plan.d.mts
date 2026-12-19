/** Types for tools/shard-plan.mjs, so TypeScript callers can import it without casts. */

export type Durations = Record<string, number>;

export interface OutputStream {
  write(text: string): unknown;
}

export interface VitestJsonReport {
  testResults?: { name: string; startTime: number; endTime: number }[];
}

export const DURATIONS_FILE: string;
export const MIN_WEIGHT: number;
export function relativeKey(root: string, file: string): string;
export function planShards(files: readonly string[], weights: Durations, count: number): string[][];
export function shardSpecs<T extends { moduleId: string }>(
  specs: readonly T[],
  options: { root: string; weights: Durations; index: number; count: number },
): T[];
export function loadDurations(file?: string): Durations;
export function durationsFromReport(report: VitestJsonReport, root: string): Durations;
export function main(argv: string[], io?: { stdout: OutputStream; stderr: OutputStream }): number;
