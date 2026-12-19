import path from "path";
import type { Command } from "commander";
import * as Effect from "effect/Effect";
import { structureOperations } from "../../operations/structure-ops.js";
import { computeWatchSnapshot, formatWatchSnapshotText, startWatch } from "../../watch/index.js";
import {
  FORCE_OPTION,
  PATH_ARGUMENT,
  optionalIntegerInput,
  unvalidatedNumber,
  type CliCommandOptions,
} from "../input.js";
import { writeLine, writeResult } from "../output.js";
import { loadGraph, printOutcome, runQuery, type QueryFailure } from "../query.js";
import { action, type CliRuntime } from "../runtime.js";

interface LspOptions extends CliCommandOptions {
  diagnostics?: boolean;
}

interface WatchOptions extends CliCommandOptions {
  once?: boolean;
  debounce?: string;
}

function lspCommand(runtime: CliRuntime, targetPath: string, options: LspOptions): Effect.Effect<void, QueryFailure> {
  return Effect.gen(function* () {
    const outcome = yield* runQuery(runtime, { operation: structureOperations.lspSnapshot, targetPath, options, rawInput: {} });
    if (options.diagnostics || options.json) {
      printOutcome(runtime, structureOperations.lspSnapshot, outcome, options.json === true);
      return;
    }
    runtime.servers.lsp(outcome.graph);
  });
}

/**
 * Watch files until the runtime signals termination; the watcher is released when the scope closes.
 * The ready line is written only after the watcher is registered, so seeing it means a file change
 * made right away is reported.
 */
function watchUntilTerminated(
  runtime: CliRuntime,
  rootDir: string,
  debounceMs: number,
  readyText: string,
): Effect.Effect<void> {
  const watcher = Effect.acquireRelease(
    Effect.sync(() => {
      const stop = startWatch(
        rootDir,
        (file) => {
          writeLine(runtime, JSON.stringify({ event: "change", file }));
        },
        { debounceMs },
      );
      writeLine(runtime, readyText);
      return stop;
    }),
    (stop) => Effect.sync(stop),
  );
  return Effect.scoped(watcher.pipe(Effect.flatMap(() => runtime.terminated)));
}

function watchCommand(
  runtime: CliRuntime,
  targetPath: string,
  options: WatchOptions,
): Effect.Effect<void, QueryFailure> {
  return Effect.gen(function* () {
    const graph = yield* loadGraph(runtime, targetPath, options);
    const snapshot = computeWatchSnapshot(graph, {
      debounceMs: unvalidatedNumber(optionalIntegerInput(options.debounce)),
    });
    const text = (): string => formatWatchSnapshotText(snapshot);
    if (options.once || options.json) {
      writeResult(runtime, options.json === true, snapshot, text);
      return;
    }
    yield* watchUntilTerminated(runtime, path.resolve(targetPath), snapshot.debounceMs, text());
  });
}

export function registerLsp(program: Command, runtime: CliRuntime): void {
  program
    .command("lsp")
    .description("Start advisory LSP server or print a diagnostics snapshot")
    .argument(...PATH_ARGUMENT)
    .option("--diagnostics", "Print diagnostics/hover snapshot and exit")
    .option("--json", "Output snapshot as JSON")
    .option(...FORCE_OPTION)
    .action(action(runtime, (targetPath: string, options: LspOptions) => lspCommand(runtime, targetPath, options)));
}

export function registerWatch(program: Command, runtime: CliRuntime): void {
  program
    .command("watch")
    .description("Keep analysis warm while editing; use --once for CI-safe snapshot")
    .argument(...PATH_ARGUMENT)
    .option("--once", "Print a watch readiness snapshot and exit")
    .option("--debounce <ms>", "Debounce interval in milliseconds (default: 250)")
    .option("--json", "Output as JSON")
    .option(...FORCE_OPTION)
    .action(action(runtime, (targetPath: string, options: WatchOptions) => watchCommand(runtime, targetPath, options)));
}
