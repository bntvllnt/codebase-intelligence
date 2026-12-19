import type { Target } from "./verify-cli-real-targets.mjs";

export const LARGE_REPO_FILE_THRESHOLD: number;
export const GENERATED_DIRS: ReadonlySet<string>;

export function arrayAt(value: unknown, keys: readonly string[]): unknown[];
export function hotspotFiles(hotspots: unknown): string[];
export function firstExportName(fileContext: unknown): unknown;
export function overviewFileCount(overview: unknown): number;
export function assertParsedToTrackedRatio(trackedFiles: number, parsedFiles: number): void;
export function assertDependencyDensity(overview: unknown): void;
export function assertTargetThresholds(target: Target, overview: unknown): void;
export function assertNoBannedPaths(value: unknown, location: string): void;
export function findBannedPath(value: unknown, keyPath?: readonly string[]): string;

export function checkOverview(overview: unknown, target: Target, trackedFiles: number): string;
export function checkHotspots(hotspots: unknown): string;
export function checkFile(result: unknown, target: Target): string;
export function checkSearch(result: unknown): string;
export function checkChanges(result: unknown): string;
export function checkDependents(result: unknown): string;
export function checkCommandPayload(command: string, result: unknown): string;
export function checkDuplicates(result: unknown): string;
export function checkCheckResult(result: unknown, status: number | null): string;
export function checkSymbol(result: unknown, target: Target): string;
export function checkImpact(result: unknown, target: Target): string;
export function checkRename(result: unknown, target: Target): string;
export function checkInit(hasAgentFiles: boolean, result: unknown): string;
export function checkErrorMessage(result: { stderr: string }, expected: string, missingMessage: string): string;
