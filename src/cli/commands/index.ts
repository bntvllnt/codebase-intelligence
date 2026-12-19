import { registerCheck, registerCi } from "./gate.js";
import { registerInit } from "./init.js";
import { registerMcp, registerRootAction } from "./mcp-mode.js";
import {
  registerChanges,
  registerDependents,
  registerFile,
  registerHotspots,
  registerImpact,
  registerOverview,
  registerRename,
  registerSearch,
  registerSymbol,
} from "./queries.js";
import {
  registerBoundaries,
  registerDrift,
  registerDuplicates,
  registerHealth,
  registerHighways,
  registerMap,
  registerOpportunities,
} from "./reports.js";
import { registerLsp, registerWatch } from "./serve.js";
import { registerDoctor, registerExplain, registerHistory, registerHooks, registerMigrateConfig } from "./setup.js";
import {
  registerArchitecture,
  registerClusters,
  registerDeadExports,
  registerForces,
  registerGroups,
  registerModules,
  registerOwners,
  registerProcesses,
  registerWorkspaces,
} from "./structure.js";
import type { CliRegistrar } from "../runtime.js";

/**
 * Every command the published CLI offers, in the order `--help` lists them, then the root action
 * that starts MCP mode for a bare path. Commander prints commands in registration order and that
 * text is a public contract, so reorder only on purpose.
 */
export const CLI_COMMANDS: readonly CliRegistrar[] = [
  registerOverview,
  registerHotspots,
  registerFile,
  registerSearch,
  registerChanges,
  registerDependents,
  registerModules,
  registerForces,
  registerDeadExports,
  registerOpportunities,
  registerDuplicates,
  registerGroups,
  registerSymbol,
  registerImpact,
  registerRename,
  registerProcesses,
  registerMap,
  registerDrift,
  registerHealth,
  registerBoundaries,
  registerHighways,
  registerClusters,
  registerOwners,
  registerArchitecture,
  registerWorkspaces,
  registerLsp,
  registerWatch,
  registerMigrateConfig,
  registerHooks,
  registerHistory,
  registerExplain,
  registerDoctor,
  registerCi,
  registerInit,
  registerCheck,
  registerMcp,
  registerRootAction,
];
