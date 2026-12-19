import fs from "fs";
import path from "path";
import type { Command } from "commander";
import { Effect } from "effect";
import { z } from "zod";
import { loadCodebaseGraph, prepareGraphCache } from "../../graph-loader/index.js";
import { startMcpServer } from "../../mcp/index.js";
import { importGraph } from "../../persistence/index.js";
import { cleanIndexDirectories } from "../../persistence/index-dir.js";
import type { GraphLoadFailure } from "../failures.js";
import { PATH_ARGUMENT } from "../input.js";
import { progressReporter, writeProgress } from "../output.js";
import { toGraphLoadFailure } from "../query.js";
import { action, attempt, attemptPromise, type CliRuntime } from "../runtime.js";

interface McpOptions {
  mcp?: boolean;
  index?: boolean;
  force?: boolean;
  status?: boolean;
  clean?: boolean;
}

const indexMetaSchema = z.object({ timestamp: z.string() });

function removeIndexes(runtime: CliRuntime, targetPath: string): void {
  const removed = cleanIndexDirectories(targetPath);
  if (removed.length === 0) writeProgress(runtime, "No index found.");
  for (const dir of removed) writeProgress(runtime, `Removed index at ${dir}`);
}

function printIndexStatus(runtime: CliRuntime, targetPath: string): void {
  const cache = prepareGraphCache({ targetPath, onProgress: progressReporter(runtime) });
  const result = importGraph(cache.indexDir);
  if (!result) {
    writeProgress(runtime, "No index found. Run with --index to create one.");
    return;
  }
  const meta = indexMetaSchema.parse(JSON.parse(fs.readFileSync(path.join(cache.indexDir, "meta.json"), "utf-8")));
  writeProgress(runtime, "Index status:");
  writeProgress(runtime, `  Head:      ${result.headHash}`);
  writeProgress(runtime, `  Indexed:   ${meta.timestamp}`);
  writeProgress(runtime, `  Cache key: ${result.cacheKey ? result.cacheKey.slice(0, 12) : "legacy"}`);
  writeProgress(runtime, `  Files:     ${result.graph.nodes.filter((node) => node.type === "file").length}`);
  writeProgress(runtime, `  Symbols:   ${result.graph.symbolNodes.length}`);
  writeProgress(runtime, `  Edges:     ${result.graph.edges.length}`);
}

function serveMcp(runtime: CliRuntime, targetPath: string, options: McpOptions): Effect.Effect<void, GraphLoadFailure> {
  return Effect.gen(function* () {
    const loaded = yield* attempt(
      () =>
        loadCodebaseGraph({
          targetPath,
          force: options.force === true,
          persist: options.index === true,
          cliVersion: runtime.version,
          onProgress: progressReporter(runtime),
        }),
      toGraphLoadFailure,
    );
    runtime.cacheFacts = loaded.cacheFacts;
    yield* attemptPromise(() => startMcpServer(loaded.graph), toGraphLoadFailure);
  });
}

/** Maintain the index (`--clean`, `--status`) or start the MCP stdio server on the given path. */
function mcpModeCommand(
  runtime: CliRuntime,
  targetPath: string,
  options: McpOptions,
): Effect.Effect<void, GraphLoadFailure> {
  if (options.clean) return Effect.sync(() => { removeIndexes(runtime, targetPath); });
  if (options.status) return Effect.sync(() => { printIndexStatus(runtime, targetPath); });
  return serveMcp(runtime, targetPath, options);
}

export function registerMcp(program: Command, runtime: CliRuntime): void {
  program
    .command("mcp", { hidden: true })
    .description("Start MCP stdio server (explicit)")
    .argument(...PATH_ARGUMENT)
    .option("--index", "Persist graph index")
    .option("--force", "Re-index even if HEAD unchanged")
    .action(action(runtime, (targetPath: string, options: McpOptions) => mcpModeCommand(runtime, targetPath, options)));
}

/** Bare `codebase-intelligence <path>` starts MCP mode; with no path it prints help. */
export function registerRootAction(program: Command, runtime: CliRuntime): void {
  program
    .argument("[path]", "Path to codebase (starts MCP mode)")
    .option("--mcp", "Start as MCP stdio server (backward compatibility)")
    .option("--index", "Persist graph index to .codebase-intelligence/")
    .option("--force", "Re-index even if HEAD unchanged")
    .option("--status", "Print index status and exit")
    .option("--clean", "Remove .codebase-intelligence/ and legacy .code-visualizer/ indexes and exit")
    .action(
      action(runtime, (targetPath: string | undefined, options: McpOptions) => {
        if (!targetPath) return Effect.sync(() => { program.outputHelp(); });
        return mcpModeCommand(runtime, targetPath, options);
      }),
    );
}
