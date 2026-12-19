import path from "path";
import type { Command } from "commander";
import * as Effect from "effect/Effect";
import { projectOperations } from "../../operations/project-ops.js";
import { qualityOperations } from "../../operations/quality-ops.js";
import { structureOperations } from "../../operations/structure-ops.js";
import {
  FORCE_OPTION,
  JSON_OPTION,
  PATH_ARGUMENT,
  optionalIntegerInput,
  optionalNumberInput,
  type CliCommandOptions,
} from "../input.js";
import { printOutcome, queryCommand, runQuery, type QueryFailure, type QueryRequest } from "../query.js";
import { action, type CliRuntime } from "../runtime.js";

interface OpportunitiesOptions extends CliCommandOptions {
  limit?: string;
}

interface DuplicationOptions extends CliCommandOptions {
  mode?: string;
  minTokens?: string;
  skipLocal?: boolean;
  trace?: string;
}

interface CodebaseMapOptions extends CliCommandOptions {
  focus?: string;
  scope?: string;
  depth?: string;
  format?: string;
  contextBudget?: string;
}

interface ContentDriftOptions extends CliCommandOptions {
  focus?: string;
  scope?: string;
  minScore?: string;
}

interface HealthOptions extends CliCommandOptions {
  minScore?: string;
  score?: boolean;
}

interface BoundariesOptions extends CliCommandOptions {
  config?: string;
  preset?: string;
  list?: boolean;
}

interface HighwaysOptions extends CliCommandOptions {
  operation?: string;
  shape?: string;
  minRoutes?: string;
  propose?: boolean;
  trace?: string;
}

function gatedQuery<TInput extends object, TResult extends { readonly verdict: string }>(
  runtime: CliRuntime,
  request: QueryRequest<TInput, TResult>,
): Effect.Effect<void, QueryFailure> {
  return runQuery(runtime, request).pipe(
    Effect.map((outcome) => {
      printOutcome(runtime, request.operation, outcome, request.options.json === true);
      if (outcome.result.verdict === "fail") runtime.exitCode = 1;
    }),
  );
}

export function registerOpportunities(program: Command, runtime: CliRuntime): void {
  program
    .command("opportunities")
    .description("Rank code quality and refactoring opportunities for AI agents")
    .argument(...PATH_ARGUMENT)
    .option("--limit <n>", "Max opportunities (default: 20)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: OpportunitiesOptions) =>
        queryCommand(runtime, {
          operation: qualityOperations.opportunities,
          targetPath,
          options,
          rawInput: { limit: optionalIntegerInput(options.limit) },
        }),
      ),
    );
}

export function registerDuplicates(program: Command, runtime: CliRuntime): void {
  program
    .command("duplicates")
    .description("Detect duplicate function families (strict, mild, weak)")
    .argument(...PATH_ARGUMENT)
    .option("--mode <mode>", "Clone mode: strict, mild, or weak (default: mild)")
    .option("--min-tokens <n>", "Minimum tokens to consider (default: 30)")
    .option("--skip-local", "Ignore duplicate families confined to one file")
    .option("--trace <id>", "Return token evidence for a duplicate family id")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: DuplicationOptions) =>
        queryCommand(runtime, {
          operation: qualityOperations.duplication,
          targetPath,
          options,
          rawInput: {
            mode: options.mode,
            minTokens: optionalIntegerInput(options.minTokens),
            skipLocal: options.skipLocal,
            trace: options.trace,
          },
        }),
      ),
    );
}

export function registerMap(program: Command, runtime: CliRuntime): void {
  program
    .command("map")
    .description("Focused codebase graph plus token-bounded context pack")
    .argument(...PATH_ARGUMENT)
    .option("--focus <symbolOrFile>", "Symbol, file, or scope to focus on")
    .option("--scope <scope>", "Directory/module scope to include")
    .option("--depth <n>", "Graph traversal depth (default: 1)")
    .option("--format <format>", "Output format: markdown, json, dot, or graphml")
    .option("--context-budget <n>", "Approximate context pack token budget (default: 1200)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: CodebaseMapOptions) =>
        Effect.gen(function* () {
          const outcome = yield* runQuery(runtime, {
            operation: projectOperations.codebaseMap,
            targetPath,
            options,
            rawInput: {
              focus: options.focus,
              scope: options.scope,
              depth: optionalIntegerInput(options.depth),
              format: options.format,
              contextBudget: optionalIntegerInput(options.contextBudget),
            },
          });
          const asJson = options.json === true || outcome.input.format === "json";
          printOutcome(runtime, projectOperations.codebaseMap, outcome, asJson);
        }),
      ),
    );
}

export function registerDrift(program: Command, runtime: CliRuntime): void {
  program
    .command("drift")
    .description("Detect file, folder, side-effect, shape, and test placement drift")
    .argument(...PATH_ARGUMENT)
    .option("--focus <fileOrSymbol>", "File, scope, or symbol text to focus on")
    .option("--scope <scope>", "Directory/module scope to include")
    .option("--min-score <n>", "Minimum drift score to report (default: 35)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: ContentDriftOptions) =>
        queryCommand(runtime, {
          operation: qualityOperations.contentDrift,
          targetPath,
          options,
          rawInput: {
            focus: options.focus,
            scope: options.scope,
            minScore: optionalNumberInput(options.minScore),
          },
        }),
      ),
    );
}

export function registerHealth(program: Command, runtime: CliRuntime): void {
  program
    .command("health")
    .description("Compute a CI-gateable health score with maintainability, CRAP, coverage, and risk hotspots")
    .argument(...PATH_ARGUMENT)
    .option("--score", "Print compact health score text")
    .option("--min-score <n>", "Minimum health score before exit 1 (default: 70)")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: HealthOptions) =>
        gatedQuery(runtime, {
          operation: qualityOperations.health,
          targetPath,
          options,
          rawInput: { minScore: optionalNumberInput(options.minScore), score: options.score },
          context: { rootDir: path.resolve(targetPath) },
        }),
      ),
    );
}

export function registerBoundaries(program: Command, runtime: CliRuntime): void {
  program
    .command("boundaries")
    .description("Evaluate architecture boundary zones and import rules")
    .argument(...PATH_ARGUMENT)
    .option("--config <path>", "Config file path (overrides discovery)")
    .option("--preset <preset>", "Preset: bulletproof, layered, hexagonal, or feature-sliced")
    .option("--list", "List resolved zones and rules")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: BoundariesOptions) =>
        gatedQuery(runtime, {
          operation: structureOperations.boundaries,
          targetPath,
          options,
          rawInput: { preset: options.preset, list: options.list },
          context: { rootDir: path.resolve(targetPath), configPath: options.config },
        }),
      ),
    );
}

export function registerHighways(program: Command, runtime: CliRuntime): void {
  program
    .command("highways")
    .description("Find repeated routes that should converge on one canonical path")
    .argument(...PATH_ARGUMENT)
    .option("--operation <verb>", "Operation verb to focus on, such as create or update")
    .option("--shape <name>", "Type/DTO shape to focus on")
    .option("--min-routes <n>", "Minimum routes reaching a sink before reporting (default: 2)")
    .option("--propose", "Include reroute proposal metadata")
    .option("--trace <id>", "Return route evidence for one highway opportunity id")
    .option(...JSON_OPTION)
    .option(...FORCE_OPTION)
    .action(
      action(runtime, (targetPath: string, options: HighwaysOptions) =>
        queryCommand(runtime, {
          operation: structureOperations.highways,
          targetPath,
          options,
          rawInput: {
            operation: options.operation,
            shape: options.shape,
            minRoutes: optionalIntegerInput(options.minRoutes),
            propose: options.propose,
            trace: options.trace,
          },
        }),
      ),
    );
}
