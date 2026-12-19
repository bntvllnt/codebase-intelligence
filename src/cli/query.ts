import * as Effect from "effect/Effect";
import { GraphLoadError, loadCodebaseGraph } from "../graph-loader/index.js";
import { runOperation, type Operation } from "../operations/index.js";
import type { OperationContext } from "../operations/types.js";
import type { CodebaseGraph } from "../types/index.js";
import { GraphLoadFailure, OperationFailure, type UsageError } from "./failures.js";
import { parseInput, type CliCommandOptions } from "./input.js";
import { progressReporter, writeResult } from "./output.js";
import { attempt, type CliRuntime } from "./runtime.js";

export function toGraphLoadFailure(error: unknown): GraphLoadFailure | undefined {
  return error instanceof GraphLoadError ? new GraphLoadFailure({ message: error.message }) : undefined;
}

/**
 * Load (or restore from cache) the graph for a path and remember its cache facts for JSON output.
 * The root `--force` flag and the command's own `--force` both trigger a re-index.
 */
export function loadGraph(
  runtime: CliRuntime,
  targetPath: string,
  options: CliCommandOptions,
): Effect.Effect<CodebaseGraph, GraphLoadFailure> {
  return attempt(() => {
    const result = loadCodebaseGraph({
      targetPath,
      force: options.force === true || runtime.reindexAll,
      persist: true,
      cliVersion: runtime.version,
      onProgress: progressReporter(runtime),
    });
    runtime.cacheFacts = result.cacheFacts;
    return result.graph;
  }, toGraphLoadFailure);
}

function suggestionsOf(data: unknown): readonly string[] {
  if (typeof data !== "object" || data === null || !("suggestions" in data) || !Array.isArray(data.suggestions)) {
    return [];
  }
  return data.suggestions.map((suggestion: unknown) => String(suggestion));
}

/** Run an operation on a loaded graph; an operation error becomes an exit-1 failure with suggestions. */
export function executeOperation<TInput extends object, TResult>(
  operation: Operation<TInput, TResult>,
  graph: CodebaseGraph,
  input: TInput,
  context: OperationContext,
): Effect.Effect<TResult, OperationFailure> {
  return Effect.suspend(() => {
    const run = runOperation(operation, graph, input, context);
    if (run.ok) return Effect.succeed(run.data);
    return Effect.fail(new OperationFailure({ message: run.error, suggestions: suggestionsOf(run.data) }));
  });
}

export interface QueryRequest<TInput extends object, TResult> {
  readonly operation: Operation<TInput, TResult>;
  readonly targetPath: string;
  readonly options: CliCommandOptions;
  readonly rawInput: unknown;
  readonly context?: OperationContext;
}

export interface QueryOutcome<TInput extends object, TResult> {
  readonly graph: CodebaseGraph;
  readonly input: TInput;
  readonly result: TResult;
}

export type QueryFailure = UsageError | GraphLoadFailure | OperationFailure;

/** Validate input, load the graph, then run the operation, in that order. */
export function runQuery<TInput extends object, TResult>(
  runtime: CliRuntime,
  request: QueryRequest<TInput, TResult>,
): Effect.Effect<QueryOutcome<TInput, TResult>, QueryFailure> {
  return Effect.gen(function* () {
    const input = yield* parseInput(request.operation, request.rawInput);
    const graph = yield* loadGraph(runtime, request.targetPath, request.options);
    const result = yield* executeOperation(request.operation, graph, input, request.context ?? {});
    return { graph, input, result };
  });
}

/** Print an outcome as JSON or as the operation's text rendering. */
export function printOutcome<TInput extends object, TResult>(
  runtime: CliRuntime,
  operation: Operation<TInput, TResult>,
  outcome: QueryOutcome<TInput, TResult>,
  asJson: boolean,
): void {
  writeResult(runtime, asJson, outcome.result, () => operation.formatText(outcome.result, outcome.input));
}

/** The common command flow: query, then print as JSON when `--json` is set. */
export function queryCommand<TInput extends object, TResult>(
  runtime: CliRuntime,
  request: QueryRequest<TInput, TResult>,
): Effect.Effect<void, QueryFailure> {
  return runQuery(runtime, request).pipe(
    Effect.map((outcome) => {
      printOutcome(runtime, request.operation, outcome, request.options.json === true);
    }),
  );
}
