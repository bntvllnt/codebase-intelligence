import { createRequire } from "module";
import type { Command } from "commander";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Either from "effect/Either";
import * as Exit from "effect/Exit";
import { z } from "zod";
import type { AgentId } from "../install/index.js";
import type { PromptSelection } from "../install/prompt.js";
import type { CacheFacts, CodebaseGraph, ProjectSession } from "../types/index.js";
import { describeDefect, describeFailure, type CliFailure } from "./failures.js";

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

/** Long-running servers that own the process's stdio once started. */
export interface CliServers {
  readonly lsp: (graph: CodebaseGraph) => void;
  readonly mcp: (session: ProjectSession) => Promise<void>;
}

/** Everything the CLI takes from the host process, so tests can supply their own. */
export interface CliEnvironment {
  readonly io: CliIo;
  /** Completes when the host asks long-running commands to stop. */
  readonly terminated: Effect.Effect<void>;
  readonly isInteractive: () => boolean;
  /** Asks the user which init targets to set up; resolves to `null` when they cancel. */
  readonly prompt: (agents: readonly AgentId[], skill: boolean) => Promise<PromptSelection | null>;
  readonly servers: CliServers;
  /** The user's home directory, where `init --skill` installs the global skill. */
  readonly homeDir: () => string;
}

/** Per-run state. Created once per `runCli` call; never shared between runs. */
export interface CliRuntime extends CliEnvironment {
  readonly version: string;
  cacheFacts: CacheFacts | null;
  exitCode: number;
  reindexAll: boolean;
}

/** Adds one command, or the root action, to the program. */
export type CliRegistrar = (program: Command, runtime: CliRuntime) => void;

function readPackageVersion(): string {
  const manifest = z.object({ version: z.string() }).parse(createRequire(import.meta.url)("../../package.json"));
  return manifest.version;
}

export function createRuntime(environment: CliEnvironment): CliRuntime {
  return {
    ...environment,
    version: readPackageVersion(),
    cacheFacts: null,
    exitCode: 0,
    reindexAll: false,
  };
}

function settle<F extends CliFailure>(error: unknown, classify: (error: unknown) => F | undefined): Effect.Effect<never, F> {
  const failure = classify(error);
  return failure === undefined ? Effect.die(error) : Effect.fail(failure);
}

/**
 * Run synchronous code and turn the errors `classify` recognizes into typed failures.
 * Any other thrown value stays an unexpected defect and is reported as `Fatal:`.
 */
export function attempt<A, F extends CliFailure>(
  thunk: () => A,
  classify: (error: unknown) => F | undefined,
): Effect.Effect<A, F> {
  return Effect.try({ try: thunk, catch: (error) => error }).pipe(Effect.catchAll((error) => settle(error, classify)));
}

/** Async counterpart of {@link attempt}. */
export function attemptPromise<A, F extends CliFailure>(
  thunk: () => Promise<A>,
  classify: (error: unknown) => F | undefined,
): Effect.Effect<A, F> {
  return Effect.tryPromise({ try: thunk, catch: (error) => error }).pipe(
    Effect.catchAll((error) => settle(error, classify)),
  );
}

/**
 * Execute one command effect. Typed failures print their stderr text and set the exit code;
 * unexpected defects print `Fatal:` and set exit code 1.
 *
 * @param runtime - The per-run state that owns IO and the exit code.
 * @param program - The command's effect.
 */
export async function runEffect(runtime: CliRuntime, program: Effect.Effect<void, CliFailure>): Promise<void> {
  const exit = await Effect.runPromiseExit(program);
  if (Exit.isSuccess(exit)) return;
  const failure = Cause.failureOrCause(exit.cause);
  if (Either.isLeft(failure)) {
    const report = describeFailure(failure.left);
    runtime.io.stderr(report.stderr);
    runtime.exitCode = report.exitCode;
    return;
  }
  runtime.io.stderr(describeDefect(Cause.squash(failure.right)));
  runtime.exitCode = 1;
}

/**
 * Adapt an effect-returning command handler to a Commander action.
 * Handler exceptions thrown before the effect starts are reported like any other defect.
 */
export function action<TArgs extends readonly unknown[]>(
  runtime: CliRuntime,
  build: (...args: TArgs) => Effect.Effect<void, CliFailure>,
): (...args: TArgs) => Promise<void> {
  return (...args) => runEffect(runtime, Effect.suspend(() => build(...args)));
}
