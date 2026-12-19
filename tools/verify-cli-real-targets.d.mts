import type { Config } from "./verify-cli-real-config.mjs";

export interface Target {
  name: string;
  path: string;
  file: string;
  symbol: string;
  minFiles?: number | undefined;
  minDependencies?: number | undefined;
}

export function targetsFromSpec(values: readonly string[], namePrefix: string): Target[];
export function loadMatrixFile(filePath: string | undefined): Target[];
export function applyHeavyThresholds(
  list: Target[],
  profile: string,
  selfRoot: string,
  minFiles: number,
  minDependencies: number,
): void;
export function uniqueTargets(candidates: readonly Target[]): Target[];
export function trackedTypeScriptCount(targetPath: string): number;
export function discoverHomeTargets(
  homeDir: string,
  minTrackedFiles: number,
  options: { maxDepth: number; limit: number },
): Target[];
export function buildTargets(config: Config, root: string, homedir: string): Target[];
