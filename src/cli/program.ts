import { Command, CommanderError } from "commander";
import { describeDefect } from "./failures.js";
import { createRuntime, type CliEnvironment, type CliRegistrar, type CliRuntime } from "./runtime.js";

/**
 * Commander generates the command list in `--help`; only what it cannot express (MCP mode and a
 * starter hint) is appended. A second, hand-maintained list would drift, so Commander stays the
 * single source.
 */
const HELP_FOOTER =
  "\nMCP mode:\n" +
  "  codebase-intelligence <path>  Start MCP stdio server\n\n" +
  "Try: codebase-intelligence overview ./src";

/**
 * Build a program holding exactly `commands`. The program knows no commands of its own, so a
 * caller depends only on the commands it passes; the full list lives in `commands/index.ts`.
 *
 * @param runtime - Per-run state shared by every command.
 * @param commands - Registrars applied in order; their order is the `--help` order.
 * @returns The configured Commander program.
 */
export function buildProgram(runtime: CliRuntime, commands: readonly CliRegistrar[]): Command {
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
  for (const register of commands) register(program, runtime);
  return program;
}

/**
 * Run the CLI once and return its exit code. Output goes through `environment.io`, so callers
 * (the bin entry or a test) decide where it lands. It never rejects: an unexpected failure is
 * reported as `Fatal:` with exit code 1, like the process-level handler does.
 *
 * @param argv - Arguments after the executable and script name.
 * @param environment - Output writers, termination signal, prompt and servers.
 * @param commands - The commands the program offers, usually `CLI_COMMANDS`.
 * @returns The process exit code.
 */
export async function runCli(
  argv: readonly string[],
  environment: CliEnvironment,
  commands: readonly CliRegistrar[],
): Promise<number> {
  const runtime = createRuntime(environment);
  try {
    await buildProgram(runtime, commands).parseAsync(argv, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    runtime.io.stderr(describeDefect(error));
    return 1;
  }
  return runtime.exitCode;
}
