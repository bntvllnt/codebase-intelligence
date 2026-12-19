import { Command, CommanderError } from "commander";
import { registerCheck, registerCi } from "./commands/gate.js";
import { registerInit } from "./commands/init.js";
import { registerMcp, registerRootAction } from "./commands/mcp-mode.js";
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
} from "./commands/queries.js";
import {
  registerBoundaries,
  registerDrift,
  registerDuplicates,
  registerHealth,
  registerHighways,
  registerMap,
  registerOpportunities,
} from "./commands/reports.js";
import { registerLsp, registerWatch } from "./commands/serve.js";
import { registerDoctor, registerExplain, registerHistory, registerHooks, registerMigrateConfig } from "./commands/setup.js";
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
} from "./commands/structure.js";
import { describeDefect } from "./failures.js";
import { createRuntime, type CliEnvironment, type CliRuntime } from "./runtime.js";

type Registrar = (program: Command, runtime: CliRuntime) => void;

/**
 * Every subcommand, in the order `--help` lists them. Commander prints commands in registration
 * order and that text is a public contract, so reorder only on purpose.
 */
const SUBCOMMANDS: readonly Registrar[] = [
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
];

/**
 * Commander generates the command list in `--help`; only what it cannot express (MCP mode and a
 * starter hint) is appended. A second, hand-maintained list would drift, so Commander stays the
 * single source.
 */
const HELP_FOOTER =
  "\nMCP mode:\n" +
  "  codebase-intelligence <path>  Start MCP stdio server\n\n" +
  "Try: codebase-intelligence overview ./src";

export function buildProgram(runtime: CliRuntime): Command {
  const program = new Command();
  program.configureOutput({ writeOut: runtime.io.stdout, writeErr: runtime.io.stderr });
  program.exitOverride();
  program
    .name("codebase-intelligence")
    .description("Analyze TypeScript codebases — architecture, dependencies, metrics.")
    .version(runtime.version);
  program.addHelpText("after", HELP_FOOTER);
  program.hook("preAction", () => {
    runtime.reindexAll = program.opts<{ force?: boolean }>().force === true;
  });
  for (const register of SUBCOMMANDS) register(program, runtime);
  registerRootAction(program, runtime);
  return program;
}

/**
 * Run the CLI once and return its exit code. Output goes through `environment.io`, so callers
 * (the bin entry or a test) decide where it lands. It never rejects: an unexpected failure is
 * reported as `Fatal:` with exit code 1, like the process-level handler does.
 *
 * @param argv - Arguments after the executable and script name.
 * @param environment - Output writers, termination signal, prompt and servers.
 * @returns The process exit code.
 */
export async function runCli(argv: readonly string[], environment: CliEnvironment): Promise<number> {
  const runtime = createRuntime(environment);
  try {
    await buildProgram(runtime).parseAsync(argv, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    runtime.io.stderr(describeDefect(error));
    return 1;
  }
  return runtime.exitCode;
}
