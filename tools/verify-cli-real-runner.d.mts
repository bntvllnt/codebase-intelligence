import type { SpawnSyncReturns } from "node:child_process";

export interface Cli {
  run(args: readonly string[], okCodes?: readonly number[]): SpawnSyncReturns<string>;
  json(args: readonly string[], okCodes?: readonly number[]): unknown;
}

export interface Reporter {
  record(name: string, fn: () => string | undefined): void;
  finish(): number;
}

export function createCli(options: { cwd: string; timeoutMs: number; maxBufferBytes: number }): Cli;
export function createReporter(stdout: (line: string) => void): Reporter;
