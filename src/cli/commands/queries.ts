import path from "path";
import type { Command } from "commander";
import * as Effect from "effect/Effect";
import { fileOperations } from "../../operations/file-ops.js";
import { projectOperations } from "../../operations/project-ops.js";
import { qualityOperations } from "../../operations/quality-ops.js";
import { symbolOperations } from "../../operations/symbol-ops.js";
import { FORCE_OPTION, JSON_OPTION, PATH_ARGUMENT, optionalIntegerInput, type CliCommandOptions } from "../input.js";
import { writeProgress } from "../output.js";
import { printOutcome, queryCommand, runQuery } from "../query.js";
import { action, type CliRuntime } from "../runtime.js";

interface HotspotOptions extends CliCommandOptions {
  metric?: string;
  limit?: string;
}

interface SearchOptions extends CliCommandOptions {
  limit?: string;
}

interface ChangesOptions extends CliCommandOptions {
  scope?: string;
}

interface DependentsOptions extends CliCommandOptions {
  depth?: string;
}

interface RenameOptions extends CliCommandOptions {
  dryRun?: boolean;
}

export function registerOverview(program: Command, runtime: CliRuntime): void {
  program
    .command("overview")
    .description("High-level codebase snapshot: files, functions, modules, dependencies")
    .argument(...PATH_ARGUMENT)
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: CliCommandOptions) =>
        queryCommand(runtime, { operation: fileOperations.overview, targetPath, options, rawInput: {} }),
      ),
    );
}

export function registerHotspots(program: Command, runtime: CliRuntime): void {
  program
    .command("hotspots")
    .description("Rank files by metric (coupling, pagerank, churn, complexity, blast_radius, ...)")
    .argument(...PATH_ARGUMENT)
    .option("--metric <metric>", "Metric to rank by (default: coupling)")
    .option("--limit <n>", "Number of results (default: 10)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: HotspotOptions) =>
        Effect.gen(function* () {
          const outcome = yield* runQuery(runtime, {
            operation: qualityOperations.hotspots,
            targetPath,
            options,
            rawInput: { metric: options.metric ?? "coupling", limit: optionalIntegerInput(options.limit) },
          });
          if (options.json !== true && !options.metric) {
            writeProgress(runtime, "Showing coupling (default). Use --metric to change.");
          }
          printOutcome(runtime, qualityOperations.hotspots, outcome, options.json === true);
        }),
      ),
    );
}

export function registerFile(program: Command, runtime: CliRuntime): void {
  program
    .command("file")
    .description("Detailed file context: exports, imports, dependents, metrics")
    .argument(...PATH_ARGUMENT)
    .argument("<file>", "File to inspect (relative to codebase root)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, filePath: string, options: CliCommandOptions) =>
        queryCommand(runtime, { operation: fileOperations.fileContext, targetPath, options, rawInput: { filePath } }),
      ),
    );
}

export function registerSearch(program: Command, runtime: CliRuntime): void {
  program
    .command("search")
    .description("Keyword search across files and symbols (BM25)")
    .argument(...PATH_ARGUMENT)
    .argument("<query>", "Search query")
    .option("--limit <n>", "Number of results (default: 20)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, query: string, options: SearchOptions) =>
        queryCommand(runtime, {
          operation: fileOperations.search,
          targetPath,
          options,
          rawInput: { query, limit: options.limit === undefined ? 20 : optionalIntegerInput(options.limit) },
        }),
      ),
    );
}

export function registerChanges(program: Command, runtime: CliRuntime): void {
  program
    .command("changes")
    .description("Analyze git changes: affected files, symbols, risk metrics")
    .argument(...PATH_ARGUMENT)
    .option("--scope <scope>", "Diff scope: staged, unstaged, or all (default: all)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: ChangesOptions) =>
        queryCommand(runtime, {
          operation: projectOperations.changes,
          targetPath,
          options,
          rawInput: { scope: options.scope },
          context: { rootDir: path.resolve(targetPath) },
        }),
      ),
    );
}

export function registerDependents(program: Command, runtime: CliRuntime): void {
  program
    .command("dependents")
    .description("File-level blast radius: direct + transitive dependents")
    .argument(...PATH_ARGUMENT)
    .argument("<file>", "File to inspect (relative to codebase root)")
    .option("--depth <n>", "Max traversal depth (default: 2)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, filePath: string, options: DependentsOptions) =>
        queryCommand(runtime, {
          operation: fileOperations.dependents,
          targetPath,
          options,
          rawInput: { filePath, depth: optionalIntegerInput(options.depth) },
        }),
      ),
    );
}

export function registerSymbol(program: Command, runtime: CliRuntime): void {
  program
    .command("symbol")
    .description("Function/class context: callers, callees, metrics")
    .argument(...PATH_ARGUMENT)
    .argument("<name>", "Symbol name (e.g., 'AuthService', 'getUserById')")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, name: string, options: CliCommandOptions) =>
        queryCommand(runtime, { operation: symbolOperations.symbolContext, targetPath, options, rawInput: { name } }),
      ),
    );
}

export function registerImpact(program: Command, runtime: CliRuntime): void {
  program
    .command("impact")
    .description("Symbol-level blast radius with depth-grouped impact levels")
    .argument(...PATH_ARGUMENT)
    .argument("<symbol>", "Symbol name (e.g., 'getUserById')")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, symbol: string, options: CliCommandOptions) =>
        queryCommand(runtime, { operation: symbolOperations.impact, targetPath, options, rawInput: { symbol } }),
      ),
    );
}

export function registerRename(program: Command, runtime: CliRuntime): void {
  program
    .command("rename")
    .description("Find all references for rename planning (read-only)")
    .argument(...PATH_ARGUMENT)
    .argument("<oldName>", "Current symbol name")
    .argument("<newName>", "New symbol name")
    .option("--no-dry-run", "Actually perform the rename (default: dry run)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, oldName: string, newName: string, options: RenameOptions) =>
        queryCommand(runtime, {
          operation: symbolOperations.rename,
          targetPath,
          options,
          rawInput: { oldName, newName, dryRun: options.dryRun !== false },
        }),
      ),
    );
}
