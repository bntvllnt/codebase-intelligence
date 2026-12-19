import type { Cli, Reporter } from "./verify-cli-real-runner.mjs";
import type { Target } from "./verify-cli-real-targets.mjs";

export interface Step {
  name: string;
  run(cli: Cli): string;
}

export const initStep: Step;
export const rejectedInvocationSteps: Step[];

export function discoverFileAndSymbol(target: Target, cli: Cli): Target;
export function versionStep(expectedVersion: string): Step;
export function targetSteps(target: Target): Step[];
export function runSuite(options: {
  cli: Cli;
  reporter: Reporter;
  targets: readonly Target[];
  expectedVersion: string;
}): void;
