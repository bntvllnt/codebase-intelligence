import os from "node:os";
import * as Effect from "effect/Effect";
import { promptSelection } from "../install/prompt.js";
import { startLspServer } from "../lsp/index.js";
import { startMcpServer } from "../mcp/index.js";
import { CLI_COMMANDS } from "./commands/index.js";
import { describeDefect } from "./failures.js";
import { runCli } from "./program.js";
import type { CliEnvironment } from "./runtime.js";

type HostEvent = "SIGINT" | "SIGTERM" | "uncaughtException";
type HostListener = (error: Error) => void;

/** The part of the Node `process` the entry point uses. The real `process` satisfies it; tests supply their own. */
export interface ProcessHost {
  readonly argv: readonly string[];
  exitCode?: NodeJS.Process["exitCode"];
  readonly stdin: { readonly isTTY: boolean };
  readonly stdout: { write: (text: string) => unknown; readonly isTTY: boolean };
  readonly stderr: { write: (text: string) => unknown };
  on(event: HostEvent, listener: HostListener): unknown;
  once(event: HostEvent, listener: HostListener): unknown;
  off(event: HostEvent, listener: HostListener): unknown;
  exit(code: number): unknown;
}

/**
 * Connect the CLI to a process: its streams, its termination signal and the real stdio servers.
 *
 * @param host - The process to read from and write to.
 * @returns The environment `runCli` runs in.
 */
export function createProcessEnvironment(host: ProcessHost): CliEnvironment {
  const terminated: Effect.Effect<void> = Effect.async((resume) => {
    const onSigterm = (): void => {
      resume(Effect.void);
    };
    host.once("SIGTERM", onSigterm);
    return Effect.sync(() => {
      host.off("SIGTERM", onSigterm);
    });
  });
  return {
    io: {
      stdout: (text) => {
        host.stdout.write(text);
      },
      stderr: (text) => {
        host.stderr.write(text);
      },
    },
    terminated,
    isInteractive: () => host.stdin.isTTY && host.stdout.isTTY,
    prompt: promptSelection,
    servers: { lsp: startLspServer, mcp: startMcpServer },
    homeDir: () => os.homedir(),
  };
}

/**
 * Run the CLI as the process's entry point. SIGINT exits quietly with 0, an uncaught exception
 * prints `Fatal:` and exits 1, and the command's exit code is left on `host.exitCode` so servers
 * and watchers that are still running are not cut off.
 *
 * @param host - The process to run in.
 */
export async function runMain(host: ProcessHost): Promise<void> {
  host.on("SIGINT", () => {
    host.exit(0);
  });
  host.on("uncaughtException", (error) => {
    host.stderr.write(describeDefect(error));
    host.exit(1);
  });
  host.exitCode = await runCli(host.argv.slice(2), createProcessEnvironment(host), CLI_COMMANDS);
}
