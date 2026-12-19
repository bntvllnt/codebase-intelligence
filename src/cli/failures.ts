import * as Data from "effect/Data";

/** Invalid flag or argument value. Exit code 2. */
export class UsageError extends Data.TaggedError("UsageError")<{
  readonly message: string;
}> {}

/** An operation or command could not produce a result. Exit code 1. */
export class OperationFailure extends Data.TaggedError("OperationFailure")<{
  readonly message: string;
  readonly suggestions: readonly string[];
}> {}

/** The graph could not be parsed or loaded. Exit code 1. */
export class GraphLoadFailure extends Data.TaggedError("GraphLoadFailure")<{
  readonly message: string;
}> {}

/** The configuration file is missing or invalid. Exit code 2. */
export class ConfigFailure extends Data.TaggedError("ConfigFailure")<{
  readonly message: string;
}> {}

/** The CI gate crashed while analyzing. Exit code 3. */
export class AnalyzerFailure extends Data.TaggedError("AnalyzerFailure")<{
  readonly message: string;
}> {}

export type CliFailure = UsageError | OperationFailure | GraphLoadFailure | ConfigFailure | AnalyzerFailure;

export interface FailureReport {
  readonly stderr: string;
  readonly exitCode: number;
}

function didYouMean(suggestions: readonly string[]): string {
  if (suggestions.length === 0) return "";
  return `\nDid you mean:\n${suggestions.map((suggestion) => `  ${suggestion}\n`).join("")}`;
}

/**
 * Map a typed failure to the stderr text and exit code the CLI has always used.
 *
 * @param failure - A failure raised by a command.
 * @returns The exact stderr text and process exit code for that failure.
 */
export function describeFailure(failure: CliFailure): FailureReport {
  switch (failure._tag) {
    case "UsageError":
      return { stderr: `Error: ${failure.message}\n`, exitCode: 2 };
    case "OperationFailure":
      return { stderr: `Error: ${failure.message}\n${didYouMean(failure.suggestions)}`, exitCode: 1 };
    case "GraphLoadFailure":
      return { stderr: `Error: ${failure.message}\n`, exitCode: 1 };
    case "ConfigFailure":
      return { stderr: `Config error: ${failure.message}\n`, exitCode: 2 };
    case "AnalyzerFailure":
      return { stderr: `Analyzer error: ${failure.message}\n`, exitCode: 3 };
  }
}

/**
 * The message of a thrown value; anything that is not an `Error` is stringified.
 *
 * @param thrown - A caught value.
 * @returns Human-readable text for it.
 */
export function errorMessage(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Format an unexpected exception the way the process-level handler does.
 *
 * @param defect - The thrown value.
 * @returns The `Fatal:` line written to stderr; the exit code is 1.
 */
export function describeDefect(defect: unknown): string {
  const detail = defect instanceof Error ? (defect.stack ?? defect.message) : String(defect);
  return `Fatal: ${detail}\n`;
}
