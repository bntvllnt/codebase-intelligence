import path from "path";
import type { Command } from "commander";
import { projectOperations } from "../../operations/project-ops.js";
import { qualityOperations } from "../../operations/quality-ops.js";
import { structureOperations } from "../../operations/structure-ops.js";
import { symbolOperations } from "../../operations/symbol-ops.js";
import {
  FORCE_OPTION,
  JSON_OPTION,
  PATH_ARGUMENT,
  optionalIntegerInput,
  optionalNumberInput,
  type CliCommandOptions,
} from "../input.js";
import { queryCommand } from "../query.js";
import { action, type CliRuntime } from "../runtime.js";

interface ForcesOptions extends CliCommandOptions {
  cohesion?: string;
  tension?: string;
  escape?: string;
}

interface DeadExportsOptions extends CliCommandOptions {
  module?: string;
  limit?: string;
}

interface ProcessesOptions extends CliCommandOptions {
  entry?: string;
  limit?: string;
}

interface ClustersOptions extends CliCommandOptions {
  minFiles?: string;
}

interface OwnersOptions extends CliCommandOptions {
  groupBy?: string;
  effort?: string;
}

interface WorkspacesOptions extends CliCommandOptions {
  base?: string;
  changed?: boolean;
}

export function registerModules(program: Command, runtime: CliRuntime): void {
  program
    .command("modules")
    .description("Module architecture: cohesion, cross-module deps, circular deps")
    .argument(...PATH_ARGUMENT)
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: CliCommandOptions) =>
        queryCommand(runtime, { operation: structureOperations.moduleStructure, targetPath, options, rawInput: {} }),
      ),
    );
}

export function registerForces(program: Command, runtime: CliRuntime): void {
  program
    .command("forces")
    .description("Architectural force analysis: tension, bridges, extraction candidates")
    .argument(...PATH_ARGUMENT)
    .option("--cohesion <n>", "Min cohesion threshold (default: 0.6)")
    .option("--tension <n>", "Min tension threshold (default: 0.3)")
    .option("--escape <n>", "Min escape velocity threshold (default: 0.5)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: ForcesOptions) =>
        queryCommand(runtime, {
          operation: structureOperations.forces,
          targetPath,
          options,
          rawInput: {
            cohesionThreshold: optionalNumberInput(options.cohesion),
            tensionThreshold: optionalNumberInput(options.tension),
            escapeThreshold: optionalNumberInput(options.escape),
          },
        }),
      ),
    );
}

export function registerDeadExports(program: Command, runtime: CliRuntime): void {
  program
    .command("dead-exports")
    .description("Find unused exports across the codebase")
    .argument(...PATH_ARGUMENT)
    .option("--module <module>", "Filter by module path")
    .option("--limit <n>", "Max results (default: 20)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: DeadExportsOptions) =>
        queryCommand(runtime, {
          operation: qualityOperations.deadExports,
          targetPath,
          options,
          rawInput: { module: options.module, limit: optionalIntegerInput(options.limit) },
        }),
      ),
    );
}

export function registerGroups(program: Command, runtime: CliRuntime): void {
  program
    .command("groups")
    .description("Top-level directory groups with aggregate metrics")
    .argument(...PATH_ARGUMENT)
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: CliCommandOptions) =>
        queryCommand(runtime, { operation: structureOperations.groups, targetPath, options, rawInput: {} }),
      ),
    );
}

export function registerProcesses(program: Command, runtime: CliRuntime): void {
  program
    .command("processes")
    .description("Entry point execution flows through the call graph")
    .argument(...PATH_ARGUMENT)
    .option("--entry <name>", "Filter by entry point name")
    .option("--limit <n>", "Max processes to return")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: ProcessesOptions) =>
        queryCommand(runtime, {
          operation: symbolOperations.processes,
          targetPath,
          options,
          rawInput: { entryPoint: options.entry, limit: optionalIntegerInput(options.limit) },
        }),
      ),
    );
}

export function registerClusters(program: Command, runtime: CliRuntime): void {
  program
    .command("clusters")
    .description("Community-detected file clusters (Louvain algorithm)")
    .argument(...PATH_ARGUMENT)
    .option("--min-files <n>", "Min files per cluster (default: 0)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: ClustersOptions) =>
        queryCommand(runtime, {
          operation: structureOperations.clusters,
          targetPath,
          options,
          rawInput: { minFiles: optionalIntegerInput(options.minFiles) },
        }),
      ),
    );
}

export function registerOwners(program: Command, runtime: CliRuntime): void {
  program
    .command("owners")
    .description("Group ownership, bus-factor, and risk by owner, package, or directory")
    .argument(...PATH_ARGUMENT)
    .option("--group-by <mode>", "owner, package, or directory (default: owner)")
    .option("--effort <n>", "Minimum risk/effort score to include")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: OwnersOptions) =>
        queryCommand(runtime, {
          operation: projectOperations.ownership,
          targetPath,
          options,
          rawInput: { groupBy: options.groupBy, effort: optionalNumberInput(options.effort) },
          context: { rootDir: path.resolve(targetPath) },
        }),
      ),
    );
}

export function registerArchitecture(program: Command, runtime: CliRuntime): void {
  program
    .command("architecture")
    .description("Rank extraction, seam, tension, and locality recommendations")
    .argument(...PATH_ARGUMENT)
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: CliCommandOptions) =>
        queryCommand(runtime, {
          operation: structureOperations.architectureRecommendations,
          targetPath,
          options,
          rawInput: {},
        }),
      ),
    );
}

export function registerWorkspaces(program: Command, runtime: CliRuntime): void {
  program
    .command("workspaces")
    .description("Detect package workspaces, changed scopes, and cross-package cycles")
    .argument(...PATH_ARGUMENT)
    .option("--base <ref>", "Base git ref for changed workspace detection (default: origin/main)")
    .option("--changed", "Return only changed workspaces")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: WorkspacesOptions) =>
        queryCommand(runtime, {
          operation: projectOperations.workspaces,
          targetPath,
          options,
          rawInput: { base: options.base, changedOnly: options.changed },
          context: { rootDir: path.resolve(targetPath) },
        }),
      ),
    );
}
